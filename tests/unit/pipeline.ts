/** Runs a fixture through the real path: Gemini-style text → parser → identity → format → transcript → review → scores. */
import { readdirSync, readFileSync } from "node:fs"
import assert from "node:assert/strict"
import rubricFile from "../../rubric/rubric.v5.json"
import { loadRubric } from "../../src/domain/rubric"
import { checkIdentity, parseParts } from "../../src/domain/packet/parse"
import { assembleReview, recompute } from "../../src/domain/review"
import { readReviewBody, readStrategyBody, readTranscriptBody } from "../../src/domain/validate/answer"
import { Reporter } from "../../src/domain/validate/report"
import { checkStrategy } from "../../src/domain/validate/strategy"
import { buildTranscript } from "../../src/domain/validate/transcript"
import { SCHEMA_VERSION, type ContactState, type Review, type Rubric, type Transcript, type Turn } from "../../src/domain/types"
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

export type Run = { transcript: Transcript; review: Review; transcriptReport: Reporter }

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
    { transcript, rubric, call: { startedAt: s.call.startedAt, purposeOverride: null }, learnerNames: s.call.name ? [s.call.name] : [], now }, null,
  )
  return { transcript, review, transcriptReport }
}

/** The same call after an edit to the transcript, checked again on the same answer. */
export function edited(r: Run, change: (t: Turn) => Turn, now = r.review.updatedAt): Run {
  const transcript = { ...r.transcript, id: `${r.transcript.id}b`, revision: r.transcript.revision + 1, origin: "manual_edit" as const, turns: r.transcript.turns.map(change) }
  return { ...r, transcript, review: recompute(r.review, { transcript, rubric, call: { startedAt: r.review.createdAt, purposeOverride: null }, learnerNames: [], now }) }
}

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
