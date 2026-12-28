/** Puts packets together (§6.3). The prompt files stay word for word; everything that changes per call goes in the slots. */
import type { CallPurpose, ContactState, ExchangeStage, Lesson, RedactionToken, ReportLine, Review, Rubric, Speaker, Transcript, Turn } from "../types"
import { turnNumber } from "../ids"
import { rubricForPrompt } from "../rubric"
import { showClock, showDay } from "../time"
import {
  combinedAnswer, compact, envelopeSchema, EXAMPLE_NOTE, REVIEW_BODY, reviewAnswer, STRATEGY_BODY, strategyAnswer, transcribeAnswer, type Envelope, type ObjectSchema, type Schema,
} from "../validate/schema"
import { outreachBlocked } from "../validate/strategy"
import { fill, PROMPTS, transcriptionRules } from "./prompts"
import { redact, redactTurns, type Hide } from "./redact"

export const STEP: Record<ExchangeStage, string> = { transcribe: "transcribe", review: "review_with_transcript", review_text: "review", strategy: "strategist" }
export const PROMPT_FOR: Record<ExchangeStage, string> = {
  transcribe: PROMPTS.transcribe.version, review: PROMPTS.review.version, review_text: PROMPTS.review.version, strategy: PROMPTS.strategy.version,
}

/** What each packet shares, said before anything is copied (§6.2). */
export const PURPOSE_LINE: Record<ExchangeStage, string> = {
  transcribe: "Transcribe one call", review: "Transcribe and review one call", review_text: "Review a transcript you've checked", strategy: "Plan the next call with this learner",
}
export const NEEDS_AUDIO: Record<ExchangeStage, boolean> = { transcribe: true, review: true, review_text: false, strategy: false }

type Ids = { packetId: string; callId: string; sourceRevision: number; rubricVersion: string }
const envelope = (stage: ExchangeStage, ids: Ids): Envelope => ({ ...ids, step: STEP[stage], promptVersion: PROMPT_FOR[stage] })

const NONE = "None yet."
const lessonLines = (lessons: readonly Pick<Lesson, "text">[]) => (lessons.length ? lessons.map((l) => `- ${l.text}`).join("\n") : NONE)

const LABEL: Record<Speaker, string> = { counsellor: "COUNSELLOR", learner: "LEARNER", other: "OTHER", unknown: "UNKNOWN" }

/** Gemini's rules talk about g-numbers, so supplied turns are shown with them: t017 is g17. */
export const gOf = (turnId: string) => `g${turnNumber(turnId)}`
export const gMapFor = (turns: readonly Turn[]): Record<string, string> => Object.fromEntries(turns.map((t) => [gOf(t.id), t.id]))
export const turnLines = (turns: readonly Turn[]) =>
  turns.map((t) => `${gOf(t.id)}${t.startMs === null ? "" : ` [${showClock(t.startMs)}]`} ${LABEL[t.speaker]}${t.otherLabel ? ` (${t.otherLabel})` : ""}: ${t.text}`).join("\n")

export type BuiltPacket = { text: string; gMap: Record<string, string> | null; tokens: RedactionToken[] }

export function buildTranscribePacket(ids: Ids): BuiltPacket {
  const { packetId, callId } = ids
  return { gMap: null, tokens: [], text: fill(PROMPTS.transcribe.body, { packetId, callId, schemaTranscribe: compact(transcribeAnswer(envelope("transcribe", ids))) }) }
}

export function buildReviewPacket(input: {
  ids: Ids
  rubric: Rubric
  lessons: readonly Pick<Lesson, "text">[]
  /** null: Gemini listens to the recording. Otherwise it reviews these turns as they are. */
  transcript: Pick<Transcript, "turns" | "speakerConfirmed"> | null
  hide: readonly Hide[]
}): BuiltPacket {
  const { ids, rubric, transcript } = input
  const stage = transcript ? "review_text" : "review"
  const shown = transcript ? redactTurns(transcript.turns, input.hide) : null
  const schema = transcript ? reviewAnswer(envelope(stage, ids)) : combinedAnswer(envelope(stage, ids))
  const text = fill(PROMPTS.review.body, {
    packetId: ids.packetId,
    callId: ids.callId,
    speakerCorrections: shown
      ? `This is TEXT MODE. ${transcript?.speakerConfirmed ? "Kshitij has checked the speakers and words below." : "The speakers below have not been checked."} Words in [BRACKETS] such as [LEARNER] or [PHONE] were hidden on purpose; copy them as they are.\n\nSUPPLIED TURNS\n${turnLines(shown.turns)}`
      : "This is REVIEW MODE. The recording is attached to this message. No corrections yet.",
    transcribeRules: shown ? "Not used in text mode." : transcriptionRules(),
    rubricVersion: rubric.version,
    rubricForPrompt: rubricForPrompt(rubric),
    scoringLessons: lessonLines(input.lessons),
    schemaReview: compact(schema) + EXAMPLE_NOTE,
  })
  return { text, gMap: shown ? gMapFor(shown.turns) : null, tokens: shown?.tokens ?? [] }
}

export function contactRules(contact: ContactState, now: number): string {
  if (contact.state === "opt_out") return "STOP MODE. The learner asked not to be contacted again. Every line in nextCall must be null. Give private learning only."
  if (contact.state === "pause") {
    return outreachBlocked(contact, now)
      ? "STOP MODE. The learner said not now, and Kshitij has not set a date to try again. Every line in nextCall must be null. Give private learning only. Never suggest a date."
      : `The learner asked for a pause. Kshitij set ${contact.resumeAt ? showDay(contact.resumeAt) : "a date"} to try again. Lines may be written for that call.`
  }
  if (contact.state === "learner_initiative") return "The learner said they will contact Kshitij. Do not suggest calling them back. Write lines only for when they call."
  if (contact.state === "channel_only") return `Only ${contact.channel ?? "one channel"} is allowed. Write lines that suit it and suggest no other channel.`
  return "No limits recorded."
}

const quoteLine = (e: { turnId: string; quote: string }) => `${gOf(e.turnId)} "${e.quote}"`

/** The review for the strategist: what happened, without a single score (§6.3.3). */
export function reviewSummary(review: Review, purpose: CallPurpose): string {
  const s = review.learnerSnapshot
  const lines = [
    `Purpose: ${purpose}`,
    review.learnerGoal && `Goal: ${review.learnerGoal.statement} (${review.learnerGoal.evidence.map(quoteLine).join("; ")})`,
    s.primaryMotive && `Possible motive (${s.primaryMotive.confidence} confidence): ${s.primaryMotive.statement} (${s.primaryMotive.evidence.map(quoteLine).join("; ")})`,
    s.hiddenFear && `Possible fear (${s.hiddenFear.confidence} confidence): ${s.hiddenFear.statement} (${s.hiddenFear.evidence.map(quoteLine).join("; ")})`,
    ...s.decisionMakers.map((d) => `Also decides: ${d.who} (${d.evidence.map(quoteLine).join("; ")})`),
    ...s.constraints.map((c) => `Constraint: ${c.statement} (${c.evidence.map(quoteLine).join("; ")})`),
    ...review.questions.map((q) => `Question, ${q.status.replace("_", " ")}: ${q.topic} (${quoteLine(q.question)}${q.repeats.length ? `, asked again at ${q.repeats.map((r) => gOf(r.turnId)).join(", ")}` : ""})`),
    ...review.promises.map((p) => `Promise by ${p.owner}, ${p.agreement}: ${p.action}${p.dueWords ? `, "${p.dueWords}"` : ""}`),
    ...review.moments.map((m) => `Moment, ${m.technique.replaceAll("_", " ")}: ${m.move.map(quoteLine).join("; ")} → ${m.responseLabel.replaceAll("_", " ")}${m.landed === null ? "" : m.landed ? ", landed" : ", didn't land"}`),
    ...review.decisiveMoments.map((d) => `Turned ${d.direction} at ${gOf(d.turnId)}: ${d.summary}`),
    ...review.coaching.fix.map((f) => `To fix: ${f.text} (${f.evidence.map(quoteLine).join("; ")})`),
    ...review.flags.filter((f) => f.severity !== "review" && f.state === "confirmed").map((f) => `Confirmed breach by Kshitij: ${f.explanation} (${f.evidence.map(quoteLine).join("; ")})`),
  ]
  return lines.filter(Boolean).join("\n") || NONE
}

export function buildStrategyPacket(input: {
  ids: Ids
  transcript: Pick<Transcript, "turns">
  review: Review
  purpose: CallPurpose
  contact: ContactState
  now: number
  hide: readonly Hide[]
  /** Already redacted and packed to the word budget (§11.4). */
  memory: { learnerHistory: string; lessons: string; playbook: string; examples: string }
}): BuiltPacket {
  const { ids, memory } = input
  const shown = redactTurns(input.transcript.turns, input.hide)
  const text = fill(PROMPTS.strategy.body, {
    packetId: ids.packetId,
    callId: ids.callId,
    transcriptRedacted: turnLines(shown.turns),
    validatedReviewSummary: redact(reviewSummary(input.review, input.purpose), input.hide).text,
    contactConstraints: contactRules(input.contact, input.now),
    learnerHistory: memory.learnerHistory || "None. This is the first call Relay knows about.",
    lessons: memory.lessons || NONE,
    playbook: memory.playbook || NONE,
    memoryExamples: memory.examples || NONE,
    schemaStrategist: compact(strategyAnswer(envelope("strategy", ids))),
  })
  return { text, gMap: gMapFor(shown.turns), tokens: shown.tokens }
}

// ---------------------------------------------------------------- Repair (§6.3.4)

/** Problems another try could fix. Politeness tags or amounts Relay already handled aren't worth a message. */
const NOT_REPAIRABLE = new Set(["unsafe_line", "forbidden_claim", "instruction_as_evidence"])
export const repairable = (rejections: readonly ReportLine[]) => rejections.filter((r) => !NOT_REPAIRABLE.has(r.kind))

export function buildRepairMessage(input: { ids: Ids; stage: ExchangeStage; problems: readonly ReportLine[]; /** Relay's turn ID → the number Gemini used. */ gNumbers: Record<string, string> }): string | null {
  const problems = repairable(input.problems)
  if (!problems.length) return null
  const strategy = input.stage === "strategy"
  const body: ObjectSchema = strategy ? STRATEGY_BODY : REVIEW_BODY
  const sections = [...new Set(problems.map((p) => /^[A-Za-z]+/.exec(p.path)?.[0] ?? "").filter((s) => s in body.properties))]
  const asked = sections.length ? sections : Object.keys(body.properties)
  const ratings = [...new Set(problems.map((p) => /^ratings\[([AB]\.[a-z_]+)\]/.exec(p.path)?.[1]).filter((id): id is string => Boolean(id)))]
  const toG = (text: string) => text.replace(/\bt\d{3,}\b/g, (id) => input.gNumbers[id] ?? id)
  const schema: Schema = {
    type: "object", additionalProperties: false,
    required: ["packetId", "callId", "step", ...asked],
    properties: {
      ...envelopeSchema(envelope(input.stage, input.ids)),
      ...Object.fromEntries(asked.map((s) => [s, body.properties[s] as Schema])),
    },
  }
  return fill(PROMPTS.repair.body, {
    packetId: input.ids.packetId,
    callId: input.ids.callId,
    stage: strategy ? "strategy" : "review",
    errors: `${problems.slice(0, 40).map((p, i) => `${i + 1}. ${toG(p.detail)}`).join("\n")}\nCopy quotes exactly, character for character, from one turn.`,
    section: asked.map((s) => (s === "ratings" && ratings.length ? `ratings (only ${ratings.join(", ")})` : s)).join(", "),
    sectionSchema: compact(schema),
  })
}
