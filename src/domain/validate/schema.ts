/**
 * §6.4. The shape of every Gemini answer, as JSON Schema (draft 2020-12). The checker (conform) and the version Gemini
 * reads in the prompt (compact) both come from these objects, so they can't disagree.
 */
import { CHANGE_TALK_KINDS, FLAG_CODES, HYPOTHESIS_KINDS, RESPONSE_LABELS, TECHNIQUES } from "../types"

export const ANSWER_SCHEMA_VERSION = "1"

type Note = { description?: string; title?: string }
export type ObjectSchema = Note & { type: "object"; properties: Record<string, Schema>; required: string[]; additionalProperties: false }
export type ArraySchema = Note & { type: "array"; items: Schema; maxItems: number }
export type StringSchema = Note & { type: "string"; maxLength?: number; enum?: readonly string[]; const?: string; pattern?: string }
type Range = Note & { minimum: number; maximum: number; const?: number }
export type IntegerSchema = Range & { type: "integer" }
export type NumberSchema = Range & { type: "number" }
export type BooleanSchema = Note & { type: "boolean" }
type PlainSchema = ObjectSchema | ArraySchema | StringSchema | IntegerSchema | NumberSchema | BooleanSchema
export type NullableSchema = Note & { anyOf: [PlainSchema, { type: "null" }] }
export type Schema = PlainSchema | NullableSchema

const MAX_TEXT = 600
const MAX_QUOTE = 400
/** §6.4 caps strings at 600 characters, but a one-minute turn runs to about 1,000. Only spoken text gets this. */
const MAX_SPOKEN = 6000

const obj = (properties: Record<string, Schema>, note: Note = {}): ObjectSchema => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false, ...note })
const arr = (items: Schema, maxItems: number, note: Note = {}): ArraySchema => ({ type: "array", items, maxItems, ...note })
const str = (description?: string, maxLength = MAX_TEXT): StringSchema => ({ type: "string", maxLength, ...(description ? { description } : {}) })
const oneOf = (values: readonly string[]): StringSchema => ({ type: "string", enum: values })
const int = (minimum: number, maximum: number): IntegerSchema => ({ type: "integer", minimum, maximum })
const bool = (): BooleanSchema => ({ type: "boolean" })
const orNull = (schema: PlainSchema): NullableSchema => ({ anyOf: [schema, { type: "null" }] })

const G: StringSchema = { type: "string", pattern: "^g\\d+$", description: "g-number" }
const CLOCK: StringSchema = { type: "string", pattern: "^\\d{1,3}:\\d{2}(:\\d{2})?$", description: "mm:ss" }
const EVIDENCE = obj({ g: G, quote: str("copied exactly from that turn", MAX_QUOTE) }, { title: "Evidence" })
const evidence = (max = 6) => arr(EVIDENCE, max)
const LEVEL = oneOf(["high", "medium", "low"])

// ---------------------------------------------------------------- Bodies

export const TRANSCRIPT_BODY = obj({
  language: oneOf(["hinglish", "hindi", "english", "mixed_other"]),
  durationHeard: CLOCK,
  limitations: arr(str(), 20),
  turns: arr(obj({
    g: G, speaker: oneOf(["COUNSELLOR", "LEARNER", "OTHER", "UNKNOWN"]), otherLabel: orNull(str("who, for OTHER", 60)), speakerConfidence: LEVEL,
    start: CLOCK, end: CLOCK, text: str("exactly as spoken", MAX_SPOKEN), gloss: orNull(str("optional English gloss", MAX_SPOKEN)),
  }), 2000),
})

const RATING = obj({
  criterionId: str("from the rubric", 60), status: oneOf(["rated", "na", "unknown"]), rating: orNull(int(0, 4)), landed: orNull(bool()), reason: str(),
  evidence: evidence(), responseEvidence: evidence(), betterLine: orNull(str("Hinglish")), confidence: LEVEL,
})
const MOMENT = obj({
  technique: oneOf(TECHNIQUES), before: evidence(4), move: evidence(4), response: evidence(4), later: evidence(4),
  responseLabel: oneOf(RESPONSE_LABELS), landed: orNull(bool()), alternativeReading: orNull(str()),
})
const HUNCH = obj({ statement: str(), evidence: evidence(), confidence: LEVEL })

export const REVIEW_BODY = obj({
  purpose: oneOf(["full_counselling", "follow_up", "fee_clarification", "document_or_admin", "meeting", "wrong_number", "no_conversation", "other"]),
  limitations: arr(str(), 20),
  learnerGoal: orNull(obj({ statement: str(), evidence: evidence() })),
  ratings: arr(RATING, 40, { description: "one per rubric criterion" }),
  moments: arr(MOMENT, 60),
  flags: arr(obj({
    code: oneOf(FLAG_CODES), severity: oneOf(["hard", "penalty", "review"]), evidence: evidence(), explanation: str(),
    verification: oneOf(["unverified", "verify_before_repeating"]),
  }), 30),
  learner: obj({
    primaryMotive: orNull(HUNCH), hiddenFear: orNull(HUNCH),
    decisionMakers: arr(obj({ who: str(), evidence: evidence() }), 10),
    constraints: arr(obj({ statement: str(), evidence: evidence() }), 10),
    awarenessStage: oneOf(["exploring", "comparing", "ready", "unknown"]),
    buyingSignals: evidence(20), redFlags: evidence(20), style: orNull(str()),
    changeTalk: arr(obj({ g: G, kind: oneOf(CHANGE_TALK_KINDS), strength: int(1, 3) }), 100),
    sustainTalk: arr(obj({ g: G, kind: str("short label", 60), strength: int(1, 3) }), 100),
  }),
  questions: arr(obj({
    question: EVIDENCE, topic: str("e.g. exam timing, fees, validity", 80), repeats: evidence(), answerEvidence: evidence(),
    status: oneOf(["answered", "partly_answered", "open", "deferred", "withdrawn", "unknown"]), learnerConfirmed: orNull(bool()),
  }), 40),
  promises: arr(obj({
    owner: oneOf(["counsellor", "learner", "other"]), action: str(), dueWords: orNull(str("exact words for when", 120)),
    agreement: oneOf(["proposed", "agreed", "declined", "unclear"]), evidence: evidence(),
  }), 20),
  decisiveMoments: arr(obj({ g: G, direction: oneOf(["up", "down"]), summary: str(), evidence: evidence() }), 3),
  openness: arr(obj({ g: G, value: int(-2, 2), cause: orNull(str()) }), 60),
  coaching: obj({
    keep: arr(obj({ text: str(), evidence: evidence() }), 3),
    fix: arr(obj({ text: str("why, in one line"), evidence: evidence(), betterLine: str("Hinglish") }), 3),
    practiseLine: orNull(str()),
    thirtySecond: obj({ strongest: str(), fix: str(), openQuestion: orNull(str()) }),
  }),
})
export type ReviewSection = keyof typeof REVIEW_BODY.properties

export const STRATEGY_BODY = obj({
  read: obj({
    hypotheses: arr(obj({
      kind: oneOf(HYPOTHESIS_KINDS), statement: str(), confidence: { type: "number", minimum: 0, maximum: 1 }, evidence: evidence(),
      contrary: arr(EVIDENCE, 4, { description: "evidence against it" }), alternative: orNull(str("another reading")), tellApart: orNull(str("the one question that would tell them apart")),
    }), 3),
    realDecision: str(), whoDecides: orNull(str()), likelyNextObjection: orNull(str()),
  }),
  leverage: obj({ caresMost: str(), costOfWaitingInTheirWords: evidence(), whatMakesYesEasy: str() }),
  frameMoments: arr(obj({ g: G, held: bool(), summary: str() }), 3),
  stall: obj({
    lastTwoWay: orNull(EVIDENCE), lastClearRequest: orNull(EVIDENCE), owed: arr(str(), 10), firstUnanswered: orNull(EVIDENCE),
    alternativeExplanation: str(), noMiss: bool(),
  }),
  nextCall: obj({
    opener: orNull(str("Hinglish")), firstQuestion: orNull(str("Hinglish")), objectionPlan: orNull(str("Hinglish")), anchor: orNull(str("Hinglish")),
    close: orNull(str("Hinglish")), avoid: arr(str(), 6),
  }, { description: "every line null when contact rules say stop" }),
  sayDifferently: arr(obj({ g: G, mine: str("exact words", MAX_QUOTE), better: str("Hinglish"), why: str() }), 3),
  honestLever: bool(),
  recommendation: oneOf(["push_forward", "nurture", "defer", "disqualify"]),
})

// ---------------------------------------------------------------- Envelope

/** What Gemini must repeat. §6.2 asks for all six, but the prompts only show some, so the format carries the values. */
export type Envelope = { packetId: string; callId: string; step: string; sourceRevision: number; promptVersion: string; rubricVersion: string }

const same = (value: string): StringSchema => ({ type: "string", const: value, description: "copy exactly" })

export const envelopeSchema = (e: Envelope): Record<string, Schema> => ({
  packetId: same(e.packetId), callId: same(e.callId), step: same(e.step),
  sourceRevision: { type: "integer", minimum: 0, maximum: 100_000, const: e.sourceRevision, description: "copy exactly" },
  promptVersion: same(e.promptVersion), rubricVersion: same(e.rubricVersion),
})

export const transcribeAnswer = (e: Envelope) => obj({ ...envelopeSchema(e), ...TRANSCRIPT_BODY.properties })
export const reviewAnswer = (e: Envelope) => obj({ ...envelopeSchema(e), ...REVIEW_BODY.properties })
export const combinedAnswer = (e: Envelope) => obj({ ...envelopeSchema(e), transcript: TRANSCRIPT_BODY, review: REVIEW_BODY })
export const strategyAnswer = (e: Envelope) => obj({ ...envelopeSchema(e), ...STRATEGY_BODY.properties })

// ---------------------------------------------------------------- Checking

export type SchemaIssue = { path: string; problem: string; /** true when something was thrown away, false for a harmless tidy-up. */ lost: boolean }
type Outcome = { ok: true; value: unknown } | { ok: false }

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v)
const name = (v: unknown) => (v === null ? "null" : Array.isArray(v) ? "a list" : isObject(v) ? "an object" : `${typeof v} ${JSON.stringify(v)?.slice(0, 40)}`)
const isNullable = (s: Schema): s is NullableSchema => "anyOf" in s

/**
 * Checks a value and keeps whatever is sound. A bad item is dropped from its list and reported; it doesn't take the rest
 * of the answer with it. Nothing is ever made up: a missing required value drops the item that needed it.
 */
export function conform(schema: Schema, value: unknown, path: string, issues: SchemaIssue[]): Outcome {
  const lose = (problem: string): Outcome => {
    issues.push({ path, problem, lost: true })
    return { ok: false }
  }
  if (isNullable(schema)) {
    if (value === null || value === undefined) return { ok: true, value: null }
    const inner = conform(schema.anyOf[0], value, path, issues)
    return inner.ok ? inner : { ok: true, value: null }
  }
  if (schema.type === "object") {
    if (!isObject(value)) return lose(`should be an object, not ${name(value)}`)
    const extra = Object.keys(value).filter((key) => !(key in schema.properties))
    if (extra.length) issues.push({ path, problem: `ignored unknown field${extra.length > 1 ? "s" : ""} ${extra.map((k) => `"${k.slice(0, 40)}"`).join(", ")}`, lost: false })
    const out: Record<string, unknown> = {}
    for (const [key, sub] of Object.entries(schema.properties)) {
      const here = path ? `${path}.${key}` : key
      if (value[key] === undefined) {
        if (isNullable(sub)) out[key] = null
        else if (sub.type === "array") {
          out[key] = []
          issues.push({ path: here, problem: "was missing; treated as an empty list", lost: false })
        } else {
          issues.push({ path: here, problem: "is missing", lost: true })
          return { ok: false }
        }
        continue
      }
      const result = conform(sub, value[key], here, issues)
      if (!result.ok) return { ok: false }
      out[key] = result.value
    }
    return { ok: true, value: out }
  }
  if (schema.type === "array") {
    if (!Array.isArray(value)) return lose(`should be a list, not ${name(value)}`)
    if (value.length > schema.maxItems) issues.push({ path, problem: `had ${value.length} items; kept the first ${schema.maxItems}`, lost: false })
    const out: unknown[] = []
    value.slice(0, schema.maxItems).forEach((item, i) => {
      const result = conform(schema.items, item, `${path}[${i}]`, issues)
      if (result.ok) out.push(result.value)
    })
    return { ok: true, value: out }
  }
  if (schema.type === "boolean") {
    if (typeof value === "boolean") return { ok: true, value }
    if (value === "true" || value === "false") return { ok: true, value: value === "true" }
    return lose(`should be true or false, not ${name(value)}`)
  }
  if (schema.type === "integer" || schema.type === "number") {
    const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value
    if (typeof n !== "number" || !Number.isFinite(n) || (schema.type === "integer" && !Number.isInteger(n)) || n < schema.minimum || n > schema.maximum) {
      return lose(`should be ${schema.type === "integer" ? "a whole number" : "a number"} from ${schema.minimum} to ${schema.maximum}, not ${name(value)}`)
    }
    return { ok: true, value: n }
  }
  if (typeof value !== "string") return lose(`should be text, not ${name(value)}`)
  if (schema.enum) {
    const tidy = value.trim().toLowerCase().replace(/[\s-]+/g, "_")
    const match = schema.enum.find((option) => option.toLowerCase() === tidy)
    return match ? { ok: true, value: match } : lose(`should be one of ${schema.enum.join(", ")}, not "${value.slice(0, 40)}"`)
  }
  if (schema.pattern && !new RegExp(schema.pattern).test(value.trim())) return lose(`should be a ${schema.description ?? "known form"}, not "${value.slice(0, 40)}"`)
  if (schema.maxLength && value.length > schema.maxLength) {
    issues.push({ path, problem: `was longer than ${schema.maxLength} characters and was cut`, lost: false })
    const cut = value.slice(0, schema.maxLength)
    return { ok: true, value: cut.slice(0, Math.max(cut.lastIndexOf(" "), schema.maxLength - 80)) }
  }
  return { ok: true, value: schema.pattern ? value.trim() : value }
}

// ---------------------------------------------------------------- The compact version in the prompt

function compactType(schema: Schema, indent: string): string {
  if (isNullable(schema)) return `${compactType(schema.anyOf[0], indent)} | null`
  if (schema.title) return schema.title
  if (schema.type === "string") {
    if (schema.const !== undefined) return JSON.stringify(schema.const)
    if (schema.enum) return schema.enum.map((v) => JSON.stringify(v)).join(" | ")
    return schema.description === "g-number" ? '"g12"' : schema.description === "mm:ss" ? '"mm:ss"' : "string"
  }
  if (schema.type === "boolean") return "true | false"
  if (schema.type === "integer" || schema.type === "number") return schema.const !== undefined ? String(schema.const) : schema.type === "number" ? `${schema.minimum.toFixed(1)}-${schema.maximum.toFixed(1)}` : `${schema.minimum} to ${schema.maximum}`
  if (schema.type === "array") return `[${compactType(schema.items, indent)}]`
  const inner = `${indent}  `
  const lines = Object.entries(schema.properties).map(([key, sub], i, all) => {
    const comment = remark(sub)
    return `${inner}"${key}": ${compactType(sub, inner)}${i < all.length - 1 ? "," : ""}${comment ? `  // ${comment}` : ""}`
  })
  return `{\n${lines.join("\n")}\n${indent}}`
}

function remark(schema: Schema): string {
  const base: PlainSchema = isNullable(schema) ? schema.anyOf[0] : schema
  if (base.title) return ""
  const parts: string[] = []
  if (base.type === "array") {
    parts.push(`at most ${base.maxItems}`)
    if (!isNullable(base.items) && base.items.type === "string" && base.items.description) parts.push(base.items.description)
  }
  const said = schema.description ?? base.description
  if (said && said !== "g-number" && said !== "mm:ss") parts.push(said)
  return parts.join(", ")
}

/** Keys, types, allowed values and limits, at about a third of the length of the full JSON Schema. */
export function compact(schema: Schema): string {
  return [
    `Evidence = {"g": "g12", "quote": string}  // quote copied exactly from that turn, at most ${MAX_QUOTE} characters`,
    `Every key is required. Use null or [] when there is nothing to say. Other text fields: at most ${MAX_TEXT} characters.`,
    "",
    compactType(schema, ""),
  ].join("\n")
}

/** One worked item, so the shape is unmistakable. A test checks it against RATING above. */
export const RATING_EXAMPLE = {
  criterionId: "B.tentative_label", status: "rated", rating: 3, landed: true, reason: "Guessed the worry as a question and the learner added a new fact.",
  evidence: [{ g: "g14", quote: "Lagta hai aapko time ka dar hai?" }], responseEvidence: [{ g: "g15", quote: "Haan, shift rotate hoti hai" }],
  betterLine: null, confidence: "medium",
}
export const RATING_SCHEMA: Schema = RATING
export const EXAMPLE_NOTE = `\nEXAMPLE of one rating (invented; copy the shape, never the words):\n${JSON.stringify(RATING_EXAMPLE)}`
