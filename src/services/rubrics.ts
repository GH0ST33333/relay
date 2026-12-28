/** Which rubric is in force, and changing its weights without asking Gemini anything (§9.6). */
import shipped from "../../rubric/rubric.v5.json"
import { loadRubric, nextVersion, withWeights } from "../domain/rubric"
import { fail, ok, type Result } from "../domain/result"
import { rescore, summarise } from "../domain/review"
import { band } from "../domain/score"
import { SCHEMA_VERSION, type Call, type Review, type Rubric, type RubricVersion, type StrategistPlan, type Transcript } from "../domain/types"
import { put, type Op } from "../infra/db"
import type { Ctx } from "./context"
import { loadSettings } from "./settings"

const loaded = loadRubric(shipped)
if (!loaded.ok) throw new Error(loaded.message)
export const SHIPPED: Rubric = loaded.value

export const rubricOnFirstRun = (now: string): RubricVersion => ({ id: SHIPPED.version, rubric: SHIPPED, source: "shipped", createdAt: now, updatedAt: now, schemaVersion: SCHEMA_VERSION })

export async function activeRubric(ctx: Ctx): Promise<Rubric> {
  const { activeRubric: id } = await loadSettings(ctx)
  return (await ctx.db.get<RubricVersion>("rubrics", id))?.rubric ?? SHIPPED
}

export const rubricVersions = (ctx: Ctx) => ctx.db.all<RubricVersion>("rubrics")

/** Saves the weights as a new version, makes it active, and rescores every review with it. */
export async function changeWeights(ctx: Ctx, weights: Record<string, number>, progress?: (done: number, total: number) => void): Promise<Result<{ version: string; rescored: number }>> {
  const base = await activeRubric(ctx)
  const version = nextVersion(base.version, (await rubricVersions(ctx)).map((v) => v.id))
  const next = withWeights(base, weights, version, ctx.now().slice(0, 10))
  if (!next.ok) return fail("bad_weights", next.message)
  await ctx.write([put("rubrics", { id: version, rubric: next.value, source: "edited", ...ctx.stamp() } satisfies RubricVersion)])
  return ok({ version, rescored: await useRubric(ctx, version, progress) })
}

/** How many of my calls would change colour with these weights, before I save anything (§13.2). */
export async function previewWeights(ctx: Ctx, weights: Record<string, number>): Promise<Result<{ scored: number; changed: number }>> {
  const base = await activeRubric(ctx)
  const next = withWeights(base, weights, "preview", "")
  if (!next.ok) return fail("bad_weights", next.message)
  let scored = 0
  let changed = 0
  for (const call of (await ctx.db.all<Call>("calls")).filter((c) => c.latestReviewId)) {
    const review = await ctx.db.get<Review>("reviews", call.latestReviewId ?? "")
    const transcript = review && (await ctx.db.get<Transcript>("transcripts", review.transcriptId))
    if (!review || !transcript) continue
    const before = review.computed
    const after = rescore(review, call, transcript, next.value)
    if (after.A.score === null && after.adjustedB === null) continue
    scored++
    const colour = (score: number | null) => (score === null ? "none" : band(score, base))
    if (colour(before.A.score) !== colour(after.A.score) || colour(before.adjustedB) !== colour(after.adjustedB)) changed++
  }
  return ok({ scored, changed })
}

export async function useRubric(ctx: Ctx, version: string, progress?: (done: number, total: number) => void): Promise<number> {
  const rubric = (await ctx.db.get<RubricVersion>("rubrics", version))?.rubric
  if (!rubric) return 0
  const settings = await loadSettings(ctx)
  const calls = (await ctx.db.all<Call>("calls")).filter((c) => c.latestReviewId)
  const BATCH = 50
  for (let i = 0; i < calls.length; i += BATCH) {
    const ops: Op[] = []
    for (const call of calls.slice(i, i + BATCH)) {
      const review = await ctx.db.get<Review>("reviews", call.latestReviewId ?? "")
      const transcript = review && (await ctx.db.get<Transcript>("transcripts", review.transcriptId))
      if (!review || !transcript) continue
      const next: Review = { ...review, computed: rescore(review, call, transcript, rubric), versions: { ...review.versions, rubric: rubric.version }, updatedAt: ctx.now() }
      const plan = review.strategistPlanId ? await ctx.db.get<StrategistPlan>("plans", review.strategistPlanId) : null
      ops.push(put("reviews", next), put("calls", { ...call, summary: summarise(next, plan), updatedAt: ctx.now() }))
    }
    await ctx.write(ops)
    progress?.(Math.min(i + BATCH, calls.length), calls.length)
    // Lets the page draw between batches.
    await new Promise<void>((resume) => setTimeout(resume, 0))
  }
  await ctx.write([put("settings", { ...settings, activeRubric: version, updatedAt: ctx.now() })])
  return calls.length
}
