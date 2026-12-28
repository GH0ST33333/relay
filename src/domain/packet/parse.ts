/** §6.7. Turns what I pasted, in one part or several, into one answer. It never fills in anything that wasn't there. */
import { REVIEW_BODY, TRANSCRIPT_BODY } from "../validate/schema"
import { readPartialJson, type PartialJson } from "./json"

export const MAX_PASTE_BYTES = 2 * 1024 * 1024

export type AnswerShape = "transcribe" | "combined" | "review" | "strategy"

export type Parsed =
  | { kind: "complete"; value: Record<string, unknown>; repairs: string[] }
  /** Sound as far as it goes. `ask` is the message to send back for the rest. */
  | { kind: "needs_more"; value: Record<string, unknown>; repairs: string[]; ask: string; have: string }
  | { kind: "unreadable"; message: string }

type Json = Record<string, unknown>
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v)

const ENVELOPE_KEYS = ["packetId", "callId", "step"]
const TRANSCRIPT_KEYS = Object.keys(TRANSCRIPT_BODY.properties)
const REVIEW_KEYS = Object.keys(REVIEW_BODY.properties)
const STRATEGY_KEYS = ["read", "leverage", "frameMoments", "stall", "nextCall", "sayDifferently", "honestLever", "recommendation"]

/** Byte length without encoding the whole string first: enough to refuse a huge paste before doing any work. */
export function tooLarge(text: string): boolean {
  if (text.length > MAX_PASTE_BYTES) return true
  if (text.length * 3 <= MAX_PASTE_BYTES) return false
  let bytes = 0
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    bytes += c < 0x80 ? 1 : c < 0x800 ? 2 : c >= 0xd800 && c < 0xe000 ? 2 : 3
  }
  return bytes > MAX_PASTE_BYTES
}

/** Names Gemini might wrap a single body in, though the schema has it at the top level. */
const WRAPPERS: Record<Exclude<AnswerShape, "combined">, string[]> = { transcribe: ["transcript"], review: ["review"], strategy: ["strategy", "strategist", "plan"] }

/** Puts a body where it belongs, whether it lost its wrapper (a bare {"purpose": …} in a combined answer) or gained one. */
function place(part: Json, shape: AnswerShape): Json {
  if (shape !== "combined") {
    const wrapper = WRAPPERS[shape].find((k) => isObject(part[k]))
    if (!wrapper) return part
    const { [wrapper]: body, ...rest } = part
    return { ...rest, ...(body as Json) }
  }
  if ("transcript" in part || "review" in part) return part
  const pick = (keys: string[]) => Object.fromEntries(Object.entries(part).filter(([k]) => keys.includes(k)))
  const rest = Object.fromEntries(Object.entries(part).filter(([k]) => !TRANSCRIPT_KEYS.includes(k) && !REVIEW_KEYS.includes(k)))
  // "limitations" is in both bodies, so it goes with whichever body the rest of the part belongs to.
  if ("turns" in part) return { ...rest, transcript: pick(TRANSCRIPT_KEYS) }
  if (REVIEW_KEYS.some((k) => k in part && k !== "limitations")) return { ...rest, review: pick(REVIEW_KEYS) }
  return part
}

const recognised = (part: unknown): part is Json =>
  isObject(part) && [...ENVELOPE_KEYS, "transcript", "review", "turns", "ratings", "purpose", "coaching", "learner", ...STRATEGY_KEYS].some((k) => k in part)

/** What makes two list items "the same" when a second part repeats the end of the first. */
const identity = (item: unknown): string =>
  isObject(item) && typeof item.g === "string" && "text" in item ? `turn ${item.g}` : isObject(item) && typeof item.criterionId === "string" ? `rating ${item.criterionId}` : JSON.stringify(item)

function merge(base: unknown, extra: unknown): unknown {
  if (Array.isArray(base) && Array.isArray(extra)) {
    const have = new Set(base.map(identity))
    return [...base, ...extra.filter((item) => !have.has(identity(item)))]
  }
  if (isObject(base) && isObject(extra)) {
    const out: Json = { ...base }
    for (const [key, value] of Object.entries(extra)) out[key] = key in out ? merge(out[key], value) : value
    return out
  }
  return base === undefined ? extra : base
}

/** Every JSON object at the top level of the paste, skipping prose and Markdown fences around and between them. */
function objectsIn(text: string): { reads: PartialJson[]; startsWithItem: boolean; firstError: string | null } {
  const reads: PartialJson[] = []
  let startsWithItem: boolean | null = null
  let firstError: string | null = null
  let from = text.indexOf("{")
  while (from >= 0) {
    const read = readPartialJson(text, from)
    if (read.error) {
      firstError ??= `${read.error.message} (character ${read.error.at + 1})`
      from = text.indexOf("{", from + 1)
      continue
    }
    const known = recognised(read.value)
    // A bare continuation starts with a loose item such as {"g": "g57", …}, even if a whole section follows it.
    startsWithItem ??= !known
    if (known) reads.push(read)
    if (!read.complete) break
    from = text.indexOf("{", read.end)
  }
  return { reads, startsWithItem: startsWithItem ?? false, firstError }
}

const unfence = (text: string) => text.replace(/^\s*```[a-z]*\s*$/gim, "").trim()

export function parseParts(parts: readonly string[], shape: AnswerShape): Parsed {
  let value: Json = {}
  const repairs = new Set<string>()
  let open: { text: string; read: PartialJson } | null = null

  for (const [index, raw] of parts.entries()) {
    if (tooLarge(raw)) return { kind: "unreadable", message: "That's over 2 MB, far longer than any answer. Nothing was read. Copy only Gemini's reply." }
    const { reads, startsWithItem, firstError } = objectsIn(raw)
    if (reads.length && !startsWithItem) {
      for (const read of reads) {
        value = merge(value, place(read.value as Json, shape)) as Json
        read.repairs.forEach((r) => repairs.add(r))
        open = read.complete ? null : { text: raw, read }
      }
      continue
    }
    // A bare continuation: more items with no wrapper. Join it to the text it continues.
    const more = unfence(raw).replace(/^[^[{"\]}]*/, "").replace(/^\[(?=\s*\{)/, "")
    if (open && more) {
      const joined: string = `${open.text.slice(0, open.read.resumeAt)}${open.read.needsComma && !/^[\]}]/.test(more) ? "," : ""}${more}`
      const read = readPartialJson(joined, joined.indexOf("{"))
      const moved = read.complete || read.resumeAt > open.read.resumeAt + 1
      if (!read.error && moved && recognised(read.value)) {
        value = merge(value, place(read.value, shape)) as Json
        read.repairs.forEach((r) => repairs.add(r))
        open = read.complete ? null : { text: joined, read }
        continue
      }
    }
    return {
      kind: "unreadable",
      message: index > 0
        ? "This part doesn't continue the earlier one. The earlier part is kept. Ask Gemini to continue again, then paste its new reply."
        : firstError
          ? `This isn't valid JSON: ${firstError}. Nothing was changed. Ask Gemini to send the JSON again.`
          : "There's no JSON answer in this text. Copy Gemini's whole reply and paste it again.",
    }
  }

  const list = [...repairs]
  if (open) return { kind: "needs_more", value, repairs: list, ...continuation(value, open.read.stoppedAt, shape) }
  if (shape === "combined" && value.transcript && !value.review) {
    return {
      kind: "needs_more", value, repairs: list, have: "The transcript is complete. The review is still to come.",
      ask: `The transcript is complete. Now return only the review for the same packet, as one JSON object: {"packetId": ${JSON.stringify(value.packetId)}, "callId": ${JSON.stringify(value.callId)}, "step": "review", "review": { ... }}. Use the turn numbers from your transcript. No other text.`,
    }
  }
  return { kind: "complete", value, repairs: list }
}

/** The message that asks Gemini for the rest, naming exactly where to pick up. */
function continuation(value: Json, stoppedAt: (string | number)[], shape: AnswerShape): { ask: string; have: string } {
  const turns = ((shape === "combined" ? (value.transcript as Json | undefined)?.turns : value.turns) ?? []) as Json[]
  if (stoppedAt.includes("turns")) {
    const last = Number(/^g(\d+)$/.exec(String(turns.at(-1)?.g ?? "g0"))?.[1] ?? 0)
    return { ask: `Continue the same JSON from turn g${last + 1}. Output only the remaining items.`, have: `${turns.length} complete turn${turns.length === 1 ? "" : "s"} so far` }
  }
  const at = stoppedAt.at(-1)
  const names = stoppedAt.filter((p) => typeof p === "string").join(".")
  const where = typeof at === "number" ? `item ${at + 1} of "${names}"` : `the "${names || "first"}" field`
  return { ask: `Continue the same JSON from ${where}. Output only the remaining items.`, have: `Complete up to ${where}` }
}

/** The six values every answer must repeat (§6.2). */
export type Expected = { packetId: string; callId: string; steps: string[]; sourceRevision: number; promptVersion: string; rubricVersion: string }
export type IdentityProblem = { field: "packetId" | "callId" | "step" | "sourceRevision" | "missing"; got: string }

/** A wrong packet, call, step or source is fatal. Wrong version strings aren't: the packet ID already pins those. */
export function checkIdentity(value: Json, expected: Expected): IdentityProblem | null {
  if (typeof value.packetId !== "string" || typeof value.callId !== "string") return { field: "missing", got: "" }
  if (value.packetId.trim() !== expected.packetId) return { field: "packetId", got: value.packetId.trim() }
  if (value.callId.trim() !== expected.callId) return { field: "callId", got: value.callId.trim() }
  if (typeof value.step === "string" && !expected.steps.includes(value.step.trim())) return { field: "step", got: value.step.trim() }
  if (value.sourceRevision !== undefined && Number(value.sourceRevision) !== expected.sourceRevision) return { field: "sourceRevision", got: String(value.sourceRevision) }
  return null
}
