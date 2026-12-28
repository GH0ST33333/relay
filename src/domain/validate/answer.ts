/** From parsed JSON to typed, turn-numbered data. Works section by section, so one bad section can't sink the rest. */
import type { ReportLine, ReviewSource } from "../types"
import { conform, REVIEW_BODY, STRATEGY_BODY, TRANSCRIPT_BODY, type ReviewSection, type SchemaIssue } from "./schema"
import type { StrategyBody } from "./strategy"
import type { TranscriptBody } from "./transcript"

type Json = Record<string, unknown>
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v)

export type SchemaFindings = { fixes: ReportLine[]; rejections: ReportLine[] }

export function toFindings(issues: readonly SchemaIssue[]): SchemaFindings {
  const line = (i: SchemaIssue): ReportLine => ({ kind: "format", path: i.path, detail: `${i.path || "The answer"} ${i.problem}.` })
  return { fixes: issues.filter((i) => !i.lost).map(line), rejections: issues.filter((i) => i.lost).map(line) }
}

export function readTranscriptBody(value: unknown): { body: TranscriptBody | null; found: SchemaFindings } {
  const issues: SchemaIssue[] = []
  const body = isObject(value) ? Object.fromEntries(Object.keys(TRANSCRIPT_BODY.properties).filter((k) => k in value).map((k) => [k, value[k]])) : value
  // Gemini sometimes leaves out how long it listened. The turns' own times answer that better, so it isn't fatal.
  if (isObject(body) && typeof body.durationHeard !== "string") body.durationHeard = "00:00"
  const result = conform(TRANSCRIPT_BODY, body, "transcript", issues)
  return { body: result.ok ? (result.value as TranscriptBody) : null, found: toFindings(issues) }
}

export function readStrategyBody(value: unknown): { body: StrategyBody | null; found: SchemaFindings } {
  const issues: SchemaIssue[] = []
  const body = isObject(value) ? Object.fromEntries(Object.keys(STRATEGY_BODY.properties).filter((k) => k in value).map((k) => [k, value[k]])) : value
  const result = conform(STRATEGY_BODY, body, "", issues)
  return { body: result.ok ? (result.value as StrategyBody) : null, found: toFindings(issues) }
}

export const REVIEW_SECTIONS = Object.keys(REVIEW_BODY.properties) as ReviewSection[]

const EMPTY: { [K in ReviewSection]: unknown } = {
  purpose: "other", limitations: [], learnerGoal: null, ratings: [], moments: [], flags: [], questions: [], promises: [], decisiveMoments: [], openness: [],
  learner: { primaryMotive: null, hiddenFear: null, decisionMakers: [], constraints: [], awarenessStage: "unknown", buyingSignals: [], redFlags: [], style: null, changeTalk: [], sustainTalk: [] },
  coaching: { keep: [], fix: [], practiseLine: null, thirtySecond: { strongest: "", fix: "", openQuestion: null } },
}

/** Replaces every {g, …} with {turnId, …}. A number that isn't in the map stays as it is and is reported later. */
export function withTurnIds(value: unknown, gMap: Record<string, string>): unknown {
  if (Array.isArray(value)) return value.map((v) => withTurnIds(v, gMap))
  if (!isObject(value)) return value
  return Object.fromEntries(Object.entries(value).map(([k, v]) => (k === "g" && typeof v === "string" ? ["turnId", gMap[v] ?? v] : [k, withTurnIds(v, gMap)])))
}

export function readReviewBody(value: unknown, gMap: Record<string, string>): { source: ReviewSource; found: SchemaFindings; usable: boolean } {
  const issues: SchemaIssue[] = []
  const given = isObject(value) ? value : {}
  const unavailable: string[] = []
  const out: Json = {}
  for (const section of REVIEW_SECTIONS) {
    const result = section in given ? conform(REVIEW_BODY.properties[section] as never, given[section], section, issues) : { ok: false as const }
    if (result.ok) out[section] = withTurnIds(result.value, gMap)
    else {
      out[section] = EMPTY[section]
      unavailable.push(section)
      if (!(section in given)) issues.push({ path: section, problem: "is missing", lost: true })
    }
  }
  const usable = !(unavailable.includes("ratings") && unavailable.includes("coaching")) && unavailable.length < REVIEW_SECTIONS.length / 2
  return { source: { ...(out as unknown as ReviewSource), unavailable }, found: toFindings(issues), usable }
}

/** §6.2: a repair answer replaces only what it was asked about. Ratings are matched one by one; other sections whole. */
export function applyRepair(source: ReviewSource, value: unknown, gMap: Record<string, string>): { source: ReviewSource; repaired: string[]; found: SchemaFindings } {
  const issues: SchemaIssue[] = []
  const root = isObject(value) ? { ...value, ...(isObject(value.review) ? value.review : {}) } : {}
  const next: Json = { ...source }
  const repaired: string[] = []
  for (const section of REVIEW_SECTIONS) {
    if (!(section in root)) continue
    const result = conform(REVIEW_BODY.properties[section] as never, root[section], section, issues)
    if (!result.ok) continue
    const fixed = withTurnIds(result.value, gMap)
    if (section === "ratings") {
      const incoming = fixed as ReviewSource["ratings"]
      const ids = new Set(incoming.map((r) => r.criterionId))
      next.ratings = [...source.ratings.filter((r) => !ids.has(r.criterionId)), ...incoming]
    } else next[section] = fixed
    repaired.push(section)
  }
  next.unavailable = source.unavailable.filter((s) => !repaired.includes(s))
  return { source: next as unknown as ReviewSource, repaired, found: toFindings(issues) }
}
