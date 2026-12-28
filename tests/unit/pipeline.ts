/** Runs a fixture through the real path: Gemini-style text → parser → identity → format → transcript → review → scores. */
import { readdirSync, readFileSync } from "node:fs"
import assert from "node:assert/strict"
import rubricFile from "../../rubric/rubric.v5.json"
import { loadRubric } from "../../src/domain/rubric"
import { checkIdentity, parseParts } from "../../src/domain/packet/parse"
import { assembleReview, fingerprint, recompute } from "../../src/domain/review"
import { readReviewBody, readStrategyBody, readTranscriptBody } from "../../src/domain/validate/answer"
import { Reporter } from "../../src/domain/validate/report"
import { decisionNow } from "../../src/domain/validate/review"
import { checkStrategy } from "../../src/domain/validate/strategy"
import { buildTranscript } from "../../src/domain/validate/transcript"
import { SCHEMA_VERSION, type ContactState, type IntegrityFlag, type Review, type Rubric, type Transcript, type Turn } from "../../src/domain/types"
import { sampleAnswer, SAMPLES, strategyOf, type Sample } from "../../src/services/samples"

const loaded = loadRubric(rubricFile)
assert(loaded.ok)
export const rubric: Rubric = loaded.value
export const criterionIds = rubric.criteria.map((c) => c.id)

export const FILES: Record<string, Sample> = Object.fromEntries(
  readdirSync("samples").filter((f) => f.endsWith(".json")).map((f) => {
    const s = JSON.parse(readFileSync(`samples/${f}`, "utf8")) as Sample
    return [s.id, s]
  }),
)
FILES.F14 = SAMPLES.F14

export const sample = (id: string): Sample => {
  const s = FILES[id]
  assert(s, `no fixture ${id}`)
  return s
}

export const envelopeFor = (s: Sample) => ({ packetId: `pkt_${s.id}`, callId: `cal_${s.id}`, step: "review_with_transcript", sourceRevision: 0, promptVersion: "reviewer.v5", rubricVersion: rubric.version })
export const OPEN: ContactState = { state: "open", channel: null, since: "2026-12-01T00:00:00+05:30", source: "me", resumeAt: null }

export type Run = { transcript: Transcript; review: Review; transcriptReport: Reporter; judged?: Transcript }

export function run(s: Sample, options: { text?: string; now?: string } = {}): Run {
  const now = options.now ?? s.call.startedAt
  const envelope = envelopeFor(s)
  const parsed = parseParts([options.text ?? sampleAnswer(s, envelope, criterionIds)], "combined")
  assert.equal(parsed.kind, "complete", parsed.kind === "unreadable" ? parsed.message : parsed.kind)
  const value = parsed.kind === "complete" ? parsed.value : {}
  assert.equal(checkIdentity(value, { ...envelope, steps: [envelope.step] }), null)
  const t = readTranscriptBody(value.transcript)
  assert(t.body, JSON.stringify(t.found))
  const transcriptReport = new Reporter()
  const built = buildTranscript(t.body, s.call.durationSec, null, transcriptReport)
  assert(built)
  const transcript: Transcript = { id: `trn_${s.id}`, callId: envelope.callId, revision: 1, origin: "gemini_app", speakerConfirmed: false, createdAt: now, updatedAt: now, schemaVersion: SCHEMA_VERSION, ...built }
  const { source, found } = readReviewBody(value.review, built.gMap)
  const review = assembleReview(
    { id: `rev_${s.id}`, callId: envelope.callId, packetId: envelope.packetId, route: "gemini_app", model: null, source, formatReport: found, createdAt: now, reviewerPrompt: "reviewer.v5", strategistPrompt: null },
    { transcript, judged: transcript, rubric, call: { startedAt: s.call.startedAt, purposeOverride: null }, learnerNames: s.call.name ? [s.call.name] : [], now }, null,
  )
  return { transcript, review, transcriptReport }
}

/** The same call after an edit to the transcript, checked again on the same answer. `judged` is kept from the first run. */
export function edited(r: Run, change: (t: Turn) => Turn, now = r.review.updatedAt): Run {
  const judged = r.judged ?? r.transcript
  const transcript = { ...r.transcript, id: `${r.transcript.id}b`, revision: r.transcript.revision + 1, origin: "manual_edit" as const, turns: r.transcript.turns.map(change) }
  return { ...r, transcript, judged, review: recompute(r.review, { transcript, judged, rubric, call: { startedAt: r.review.createdAt, purposeOverride: null }, learnerNames: [], now }) }
}

/** My decision on some flags, recorded the way the app does. */
export const decided = (r: Run, state: "confirmed" | "disputed", which: (f: IntegrityFlag) => boolean = () => true): Run =>
  ({ ...r, review: { ...r.review, flags: r.review.flags.map((f) => (which(f) ? { ...f, state, myVerdict: state, decision: decisionNow(f, state, state, r.transcript.turns) } : f)) } })

export function strategy(s: Sample, r: Run, contact: ContactState = OPEN, now = Date.parse(s.call.startedAt)) {
  const { body, found } = readStrategyBody(strategyOf(s))
  assert(body, JSON.stringify(found))
  return checkStrategy(body, { turns: r.transcript.turns, gMap: r.transcript.gMap, tokens: [], contact, now })
}

export const rating = (r: Run, id: string) => {
  const found = r.review.ratings.find((x) => x.criterionId === id)
  assert(found, id)
  return found
}
export const details = (lines: { detail: string }[]) => lines.map((l) => l.detail).join("\n")

// ---------------------------------------------------------------- Across calls

import type { Call, Learner, StrategistPlan } from "../../src/domain/types"
import { projectLearner, type CallEvidence, type LearnerRecords } from "../../src/domain/learner/merge"
import { citedLines, standingStrategy } from "../../src/domain/strategy"
import { talk } from "./helpers"

export const NOTHING: LearnerRecords = { questions: [], promises: [], hypotheses: [] }

export function callRecord(id: string, startedAt: string, more: Partial<Call> = {}): Call {
  return {
    id, learnerId: "lrn_1", kind: "call", direction: "outbound", startedAt, durationSec: 60, source: { type: "upload", fileName: null, fileHash: null, sizeBytes: null, mime: null }, purpose: null, purposeOverride: null,
    status: "reviewed", latestReviewId: null, starred: false, myReflection: null, keepAudio: false, excludeFromStats: false, tags: [], latestTranscriptId: null, summary: null,
    createdAt: startedAt, updatedAt: startedAt, schemaVersion: SCHEMA_VERSION, ...more,
  }
}

export function planRecord(s: Sample, r: Run, contact: ContactState = OPEN): StrategistPlan {
  const { plan, report } = strategy(s, r, contact)
  const judged = Object.fromEntries(r.transcript.turns.filter((t) => citedLines(plan).has(t.id)).map((t) => [t.id, fingerprint(t)]))
  return { ...plan, id: `pln_${s.id}`, callId: r.review.callId, learnerId: "lrn_1", promptVersion: "strategist.v3", packetId: "pkt_s", transcriptRevision: r.transcript.revision, validation: report.toReport(null), judged, model: null, createdAt: s.call.startedAt, updatedAt: s.call.startedAt, schemaVersion: SCHEMA_VERSION }
}

/** `written` is the call as it was when the strategy was made, before any fixes. */
export const evidenceOf = (s: Sample, r: Run = run(s), written: Run = r): CallEvidence => ({
  call: callRecord(r.review.callId, s.call.startedAt, { durationSec: s.call.durationSec }), review: r.review, transcript: r.transcript, strategy: s.strategy ? standingStrategy(planRecord(s, written), written.transcript, r.transcript) : null,
})

export const project = (calls: CallEvidence[], existing: LearnerRecords = NOTHING, now = "2026-12-20T10:00:00+05:30") => projectLearner("lrn_1", calls, existing, now)

export function learnerRecord(more: Partial<Learner> = {}): Learner {
  const at = "2026-12-01T10:00:00+05:30"
  return {
    id: "lrn_1", displayName: null, alias: "R-001", phoneIndex: null, phoneLast4: null, lsqLeadId: null, leadIndex: null, programmeInterest: [], universitiesDiscussed: [], stage: "unknown", stageSource: "me", tags: [],
    contactState: OPEN, notes: "", linkedLearnerIds: [], hidden: [], dismissedCues: [], createdAt: at, updatedAt: at, schemaVersion: SCHEMA_VERSION, ...more,
  }
}

/** A tiny call for testing one rule: lines in, and whatever review parts the test needs. */
export function tiny(id: string, startedAt: string, lines: string[], review: Partial<Sample["review"]> = {}): Sample {
  const who = { counsellor: "C", learner: "L", other: "O:parent", unknown: "U" } as const
  return {
    label: "SAMPLE", id, title: id, about: "Fictional.", call: { startedAt, durationSec: lines.length * 5, alias: "R-001", name: null }, limitations: [],
    turns: talk(...lines).map((t, i) => [who[t.speaker], `00:${String(i * 5).padStart(2, "0")}`, `00:${String(i * 5 + 4).padStart(2, "0")}`, t.text]),
    review: { purpose: "follow_up", goal: null, ratings: {}, flags: [], learner: { motive: null, fear: null, stage: "unknown", style: null }, questions: [], promises: [], coaching: { keep: [], fix: [], practise: null, thirty: ["", "", null] }, ...review },
    strategy: null,
  }
}
