/** Loads, checks and versions rubric files. The rubric is data: weights and wording can change without touching code. */
import { FLAG_CODES, type CallPurpose, type Criterion, type Rubric } from "./types"
import { fail, ok, type Result } from "./result"

/** The purposes a criterion can apply to. wrong_number and no_conversation are never scored. */
export const SCORED_PURPOSES: readonly CallPurpose[] = ["full_counselling", "follow_up", "fee_clarification", "document_or_admin", "meeting", "other"]

const FAMILIES = { A: ["counselling"], B: ["read", "steer", "commit"] } as const

export function rubricProblems(value: unknown): string[] {
  const r = value as Partial<Rubric> | null
  if (!r || typeof r !== "object" || !Array.isArray(r.criteria) || !r.integrity || !r.coverage || !r.bands || !r.axisWeights) return ["This isn't a Relay rubric."]
  const problems: string[] = []
  if (typeof r.version !== "string" || !r.version) problems.push("It has no version.")
  const seen = new Set<string>()
  for (const c of r.criteria as Criterion[]) {
    if (seen.has(c.id)) problems.push(`${c.id} appears twice.`)
    seen.add(c.id)
    if (c.axis !== "A" && c.axis !== "B") problems.push(`${c.id} has no axis.`)
    else if (!(FAMILIES[c.axis] as readonly string[]).includes(c.family)) problems.push(`${c.id} has an unknown family.`)
    if (!Number.isInteger(c.weight) || c.weight <= 0) problems.push(`${c.id}: the weight must be a whole number above 0.`)
    if (["0", "1", "2", "3", "4"].some((k) => !c.anchors?.[k as "0"]) || Object.keys(c.anchors ?? {}).length !== 5) problems.push(`${c.id} needs exactly five anchors, 0 to 4.`)
    const unknown = (c.appliesTo ?? []).filter((p) => !SCORED_PURPOSES.includes(p))
    if (unknown.length || !c.appliesTo?.length) problems.push(`${c.id} applies to ${unknown.length ? `unknown purposes: ${unknown.join(", ")}` : "nothing"}.`)
  }
  for (const axis of ["A", "B"] as const) {
    const total = (r.criteria as Criterion[]).filter((c) => c.axis === axis).reduce((sum, c) => sum + c.weight, 0)
    if (total !== 100) problems.push(`Axis ${axis} weights add up to ${total}, not 100.`)
  }
  if (Math.abs(r.axisWeights.A + r.axisWeights.B - 1) > 1e-9) problems.push("The two axis weights must add up to 1.")
  for (const code of FLAG_CODES) {
    const flag = r.integrity.flags?.[code]
    if (!flag) problems.push(`The flag ${code} is missing.`)
    else if (flag.severity === "penalty" && !(typeof flag.penaltyPoints === "number" && flag.penaltyPoints > 0)) problems.push(`The flag ${code} needs penalty points.`)
  }
  return problems
}

export function loadRubric(value: unknown): Result<Rubric> {
  const problems = rubricProblems(value)
  return problems.length ? fail("bad_rubric", `The rubric can't be used. ${problems.join(" ")}`) : ok(value as Rubric)
}

export const criteriaFor = (rubric: Rubric, axis: Criterion["axis"]) => rubric.criteria.filter((c) => c.axis === axis)
export const criterionById = (rubric: Rubric, id: string) => rubric.criteria.find((c) => c.id === id) ?? null

/** A new version with different weights. Old reviews keep the version they were scored with (§11.7). */
export function withWeights(rubric: Rubric, weights: Record<string, number>, version: string, createdAt: string): Result<Rubric> {
  return loadRubric({
    ...rubric, version, createdAt,
    criteria: rubric.criteria.map((c) => ({ ...c, weight: weights[c.id] ?? c.weight })),
  })
}

/** "5.1.0" → "5.1.0-k1" → "5.1.0-k2". The letter marks a version I made, not one that shipped. */
export function nextVersion(base: string, existing: readonly string[]): string {
  const root = base.replace(/-k\d+$/, "")
  const used = existing.map((v) => new RegExp(`^${root.replace(/\./g, "\\.")}-k(\\d+)$`).exec(v)?.[1]).map(Number).filter(Number.isFinite)
  return `${root}-k${Math.max(0, ...used) + 1}`
}

/** What Gemini reads: everything needed to rate, and none of the weights (so it can't aim for a score). */
export function rubricForPrompt(rubric: Rubric): string {
  return rubric.criteria.map((c) => [
    `${c.id} (axis ${c.axis}) ${c.name}`,
    c.definition,
    `Applies to: ${c.appliesTo.join(", ")}`,
    ...(["0", "1", "2", "3", "4"] as const).map((k) => `  ${k} = ${c.anchors[k]}`),
    `  Strong: ${c.strong}`,
    `  Weak: ${c.weak}`,
  ].join("\n")).join("\n\n")
}
