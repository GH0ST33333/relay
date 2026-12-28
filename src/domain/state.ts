/** The state machines in §5.15, written as tables so an illegal move is a missing row, not a forgotten `if`. */
import type { CallStatus, HypothesisStatus, JobState, PromiseRecord, PromiseState, QuestionStatus } from "./types"

type Table<S extends string, E extends string> = Record<S, Partial<Record<E, S>>>

export type Transition<S> = { ok: true; value: S } | { ok: false; message: string }

function step<S extends string, E extends string>(table: Table<S, E>, from: S, event: E): Transition<S> {
  const to = table[from][event]
  return to ? { ok: true, value: to } : { ok: false, message: `"${event}" can't happen while "${from}"` }
}

// ---------------------------------------------------------------- Call status

export type CallEvent =
  | "queue" | "mark_duplicate" | "paste" | "skip" | "unskip" | "validate"
  | "pass" | "pass_needs_speakers" | "fail" | "confirm_speakers" | "transcript_ready"
  | "edit_transcript" | "undo_edit" | "request_review" | "wrong_recording" | "keep_previous"

export const CALL_TABLE: Table<CallStatus, CallEvent> = {
  imported: { queue: "awaiting_review", mark_duplicate: "duplicate" },
  awaiting_review: { paste: "answer_pasted", skip: "skipped" },
  answer_pasted: { validate: "validating" },
  validating: { pass: "reviewed", pass_needs_speakers: "needs_speaker_check", fail: "validation_failed" },
  // A repair answer goes back in here. `keep_previous` is how a bad paste leaves an earlier good review alone.
  validation_failed: { paste: "answer_pasted", request_review: "awaiting_review", keep_previous: "reviewed", skip: "skipped" },
  // `transcript_ready` is Transcribe first: the transcript is checked and the review is still to come.
  needs_speaker_check: {
    confirm_speakers: "reviewed", transcript_ready: "awaiting_review", paste: "answer_pasted",
    edit_transcript: "needs_speaker_check", wrong_recording: "awaiting_review",
  },
  reviewed: { edit_transcript: "stale", paste: "answer_pasted", wrong_recording: "awaiting_review", request_review: "awaiting_review" },
  stale: { undo_edit: "reviewed", edit_transcript: "stale", request_review: "awaiting_review", paste: "answer_pasted", wrong_recording: "awaiting_review" },
  skipped: { unskip: "awaiting_review" },
  duplicate: {},
}

export const nextCallStatus = (from: CallStatus, event: CallEvent) => step(CALL_TABLE, from, event)

// ---------------------------------------------------------------- Job state

export type JobEvent =
  | "build_packet" | "copy" | "answer" | "validate" | "accept" | "next_exchange" | "ask_repair"
  | "fail" | "retry" | "skip" | "pause"

const anywhere = { fail: "failed", skip: "skipped", pause: "paused" } as const

export const JOB_TABLE: Table<JobState, JobEvent> = {
  queued: { build_packet: "packet_ready", ...anywhere },
  packet_ready: { copy: "waiting_for_answer", build_packet: "packet_ready", ...anywhere },
  waiting_for_answer: { answer: "answer_received", copy: "waiting_for_answer", build_packet: "packet_ready", ...anywhere },
  answer_received: { validate: "validating", answer: "answer_received", ...anywhere },
  // `next_exchange`: the transcript is in, and the review message is still to be built.
  validating: { accept: "done", next_exchange: "queued", ask_repair: "waiting_for_answer", ...anywhere },
  failed: { retry: "queued", skip: "skipped" },
  // Leaving a pause goes through resumeJob(), which returns to the exact earlier state.
  paused: { skip: "skipped" },
  // Adding strategy, or reviewing again after a correction, reopens a finished job.
  done: { build_packet: "packet_ready" },
  skipped: {},
}

export const nextJobState = (from: JobState, event: JobEvent) => step(JOB_TABLE, from, event)

export function resumeJob(job: { state: JobState; pausedFrom: JobState | null }): Transition<JobState> {
  if (job.state !== "paused" || !job.pausedFrom) return { ok: false, message: "This job isn't paused" }
  return { ok: true, value: job.pausedFrom }
}

/** §5.15: in the app route only one job may be waiting for an answer. */
export function canStartWaiting(jobId: string, jobs: { id: string; state: JobState }[]): boolean {
  return !jobs.some((job) => job.id !== jobId && job.state === "waiting_for_answer")
}

// ---------------------------------------------------------------- Promise state

/** What to show now. "Overdue" is worked out from the clock every time and never stored. */
export function promiseStateNow(p: Pick<PromiseRecord, "state" | "myState" | "dueAt" | "completion">, now: number): PromiseState {
  if (p.myState) return p.myState === "agreed" ? open(p, now) : p.myState
  if (p.completion || p.state === "done") return "done"
  if (p.state === "cancelled") return "cancelled"
  return open(p, now)
}

function open(p: Pick<PromiseRecord, "state" | "dueAt" | "myState">, now: number): PromiseState {
  if (p.dueAt && now > Date.parse(p.dueAt)) return "overdue"
  return p.myState === "agreed" ? "agreed" : p.state
}

// ---------------------------------------------------------------- Question state

export type QuestionEvent = "answered" | "partly_answered" | "deferred" | "withdrawn" | "asked_again" | "unclear"

export const QUESTION_TABLE: Table<QuestionStatus, QuestionEvent> = {
  open: { answered: "answered", partly_answered: "partly_answered", deferred: "deferred", withdrawn: "withdrawn", asked_again: "open" },
  partly_answered: { answered: "answered", partly_answered: "partly_answered", deferred: "deferred", withdrawn: "withdrawn", asked_again: "open" },
  deferred: { answered: "answered", partly_answered: "partly_answered", deferred: "deferred", withdrawn: "withdrawn", asked_again: "open" },
  // Asking again means the answer didn't hold.
  answered: { asked_again: "open", answered: "answered", partly_answered: "partly_answered", deferred: "deferred" },
  withdrawn: { asked_again: "open", answered: "answered" },
  unknown: { answered: "answered", partly_answered: "partly_answered", deferred: "deferred", withdrawn: "withdrawn", asked_again: "open", unclear: "unknown" },
}

export const nextQuestionStatus = (from: QuestionStatus, event: QuestionEvent) => step(QUESTION_TABLE, from, event)

// ---------------------------------------------------------------- Hypothesis state (§10.3)

export const SUPPORT_STEP = 0.3
export const CONTRADICTION_FACTOR = 0.4
export const CONTRADICTED_BELOW = 0.2
export const SUPPORTED_FROM = 0.35
export const STRONG_FROM = 0.7
export const CONFIRMED_FLOOR = 0.9

export const support = (c: number) => c + (1 - c) * SUPPORT_STEP
export const contradict = (c: number) => c * CONTRADICTION_FACTOR

/** Status from confidence alone. Only the learner's words or my click can make one "confirmed". */
export function statusFromConfidence(c: number): Extract<HypothesisStatus, "candidate" | "supported"> {
  return c < SUPPORTED_FROM ? "candidate" : "supported"
}
