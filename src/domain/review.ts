/** Assembles a complete review record. Pure: the same inputs always give the same record (§9.6). */
import { derivedId } from "./ids"
import { rolesOk, recordOk, computeScores } from "./score"
import { DETECTOR_VERSION } from "./detect/detectors"
import { computeMetrics } from "./detect/metrics"
import { ANSWER_SCHEMA_VERSION } from "./validate/schema"
import { citedTurns, deriveReview, type MomentVerdicts } from "./validate/review"
import type { Call, CallPurpose, CallSummary, ComputedScores, Finding, Review, Rubric, Transcript, Turn } from "./types"
import { SCHEMA_VERSION } from "./types"

/** Changes when the words or the speaker change, and changes back when they are put back. */
export const fingerprint = (turn: Pick<Turn, "speaker" | "text">) => derivedId("check", turn.speaker, turn.text)

export const purposeOf = (call: Pick<Call, "purposeOverride"> | null, review: Pick<Review, "purpose">): CallPurpose => call?.purposeOverride ?? review.purpose

/** The parts of a review that never change after Gemini's answer is accepted. */
export type ReviewIdentity = Pick<Review, "id" | "callId" | "packetId" | "route" | "model" | "source" | "formatReport" | "createdAt"> & { reviewerPrompt: string; strategistPrompt: string | null }

export type ReviewInputs = {
  transcript: Transcript
  /** The revision Gemini judged. Null if it can't be found: then any change to a cited line counts against the review. */
  judged: Pick<Transcript, "turns"> | null
  rubric: Rubric
  call: Pick<Call, "startedAt" | "purposeOverride">
  learnerNames: readonly string[]
  now: string
}

export function judgedFrom(review: Pick<Review, "source">, transcript: Pick<Transcript, "turns">): Record<string, string> {
  const cited = citedTurns(review.source)
  return Object.fromEntries(transcript.turns.filter((t) => cited.has(t.id)).map((t) => [t.id, fingerprint(t)]))
}

/** Whether every cited line reads here exactly as Gemini judged it. */
export function isAsJudged({ judged }: Pick<Review, "judged">, { turns }: Pick<Transcript, "turns">): boolean {
  const prints = new Map(turns.filter((t) => t.id in judged).map((t) => [t.id, fingerprint(t)]))
  return Object.entries(judged).every(([id, print]) => prints.get(id) === print)
}

/** Cited turns that no longer say what Gemini judged. */
export const changedTurns = (review: Pick<Review, "judged">, transcript: Pick<Transcript, "turns">) =>
  transcript.turns.filter((t) => t.id in review.judged && review.judged[t.id] !== fingerprint(t)).map((t) => t.id)

export function assembleReview(identity: ReviewIdentity, inputs: ReviewInputs, previous: Review | null): Review {
  const { transcript, rubric, call, learnerNames, now } = inputs
  const momentVerdicts = verdictsIn(previous)
  const { review, report, outdated } = deriveReview(identity.source, {
    callId: identity.callId, transcript, judged: inputs.judged ?? transcript, rubric, learnerNames, callStartedAt: call.startedAt, now,
    decided: { ratings: previous?.ratings ?? [], flags: previous?.flags ?? [], moments: momentVerdicts },
  })
  const judged = previous?.judged ?? judgedFrom(identity, transcript)
  const changed = changedTurns({ judged }, transcript)
  // Who said a line matters whatever it says, so changing that always asks for another look.
  const spoke = new Map(inputs.judged?.turns.map((t) => [t.id, t.speaker]))
  const lost = inputs.judged ? transcript.turns.filter((t) => outdated.has(t.id) || (changed.includes(t.id) && spoke.get(t.id) !== t.speaker)).map((t) => t.id) : changed
  const roles = rolesOk(transcript)
  const { reviewerPrompt, strategistPrompt, ...kept } = identity
  const validation = report.toReport(previous?.validation.repairMessage ?? null)
  validation.fixes = [...identity.formatReport.fixes, ...validation.fixes]
  validation.rejections = [...identity.formatReport.rejections, ...validation.rejections]
  validation.partial = validation.rejections.length > 0
  return {
    ...kept, ...review,
    transcriptId: transcript.id, transcriptRevision: transcript.revision,
    versions: { rubric: rubric.version, reviewerPrompt, strategistPrompt, schema: ANSWER_SCHEMA_VERSION, detectors: DETECTOR_VERSION },
    status: previous && previous.status !== "accepted" && previous.status !== "partially_accepted" ? previous.status : validation.partial ? "partially_accepted" : "accepted",
    metrics: computeMetrics({ turns: transcript.turns, rolesOk: roles, learnerNames, tags: review.learnerSnapshot, moments: review.moments }),
    computed: computeScores({ purpose: call.purposeOverride ?? review.purpose, ratings: review.ratings, flags: review.flags, rolesOk: roles, recordOk: recordOk(transcript) }, rubric),
    validation,
    strategistPlanId: previous?.strategistPlanId ?? null,
    stale: lost.length > 0,
    outdated: lost,
    momentVerdicts,
    judged,
    updatedAt: now,
    schemaVersion: SCHEMA_VERSION,
  }
}

/** A moment I can see says what I think of it now. One that is hidden keeps what I said before. */
export function verdictsIn(previous: Review | null): MomentVerdicts {
  const kept = { ...previous?.momentVerdicts }
  for (const m of previous?.moments ?? []) {
    if (m.myVerdict) kept[m.id] = m.myVerdict
    else delete kept[m.id]
  }
  return kept
}

/** Runs the checks again on the same answer: after a correction, an override, a flag decision or new rubric weights. */
export function recompute(review: Review, inputs: ReviewInputs): Review {
  return assembleReview({ ...review, reviewerPrompt: review.versions.reviewerPrompt, strategistPrompt: review.versions.strategistPrompt }, inputs, review)
}

/** Only the arithmetic, for new weights. Never touches the transcript or Gemini (§9.6). */
export function rescore(review: Review, call: Pick<Call, "purposeOverride">, transcript: Transcript, rubric: Rubric): ComputedScores {
  return computeScores({ purpose: purposeOf(call, review), ratings: review.ratings, flags: review.flags, rolesOk: rolesOk(transcript), recordOk: recordOk(transcript) }, rubric)
}

export const stillOpen = (status: string) => status === "open" || status === "partly_answered" || status === "unknown"

export function summarise(review: Review, hasStrategy: boolean): CallSummary {
  const open = review.questions.filter((q) => stillOpen(q.status))
  return {
    A: review.computed.A.score, B: review.computed.adjustedB, callScore: review.computed.callScore, coverage: review.computed.A.coverage,
    integrity: review.computed.integrity, openQuestions: open.length,
    mainConcern: open[0]?.topic ?? review.learnerSnapshot.hiddenFear?.statement ?? review.learnerSnapshot.constraints[0]?.statement ?? null,
    hasStrategy,
  }
}

/** One row per observation, so later phases can compare calls without opening each review. */
export function findingsFor(review: Review, learnerId: string | null): Finding[] {
  const row = (kind: Finding["kind"], ref: string, value: Finding["value"], landed: boolean | null, turnIds: string[], n: number): Finding => ({
    id: derivedId("finding", review.id, kind, ref, String(n)), callId: review.callId, reviewId: review.id, learnerId, kind, ref, value, landed, turnIds: [...new Set(turnIds)],
    createdAt: review.createdAt, updatedAt: review.updatedAt, schemaVersion: SCHEMA_VERSION,
  })
  return [
    ...review.ratings.map((r, i) => row("rating", r.criterionId, r.myOverride ? r.myOverride.rating ?? r.myOverride.status : r.rating ?? r.status, r.landed, r.evidence.map((e) => e.turnId), i)),
    ...review.moments.map((m, i) => row("moment", m.technique, m.responseLabel, m.landed, m.move.map((e) => e.turnId), i)),
    ...review.flags.map((f, i) => row("flag", f.code, f.state, null, f.evidence.map((e) => e.turnId), i)),
    ...review.questions.map((q, i) => row("question", q.topic, q.status, q.learnerConfirmed, [q.question.turnId, ...q.repeats.map((r) => r.turnId)], i)),
    ...review.promises.map((p, i) => row("promise", p.owner, p.agreement, null, p.evidence.map((e) => e.turnId), i)),
  ]
}
