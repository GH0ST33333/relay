/** Lessons, and what goes into a strategy packet's memory (Part 11). Review packets get lessons only. */
import { learnerHistory } from "../domain/learner/history"
import { outcomeGroup } from "../domain/learner/stall"
import { inOrder, whenOf } from "../domain/learner/merge"
import { packMemory, type PackedMemory } from "../domain/memory/budget"
import { draftLesson, pickLessons, similarLesson, speakerLesson, type LessonContext, type LessonDraft } from "../domain/memory/lessons"
import { describe, findSimilar, type Candidate, type LibraryCall } from "../domain/memory/similarity"
import { hideFor } from "../domain/packet/redact"
import { purposeOf } from "../domain/review"
import type { Call, CallPurpose, Correction, Learner, LeadStage, Lesson, OutcomeEvent, PlaybookItem, PromiseRecord, Question, Rubric, Speaker } from "../domain/types"
import { del, put, type Op } from "../infra/db"
import type { CallView } from "./calls"
import type { Ctx } from "./context"
import { evidenceFor, evidenceOfCall, listLearners } from "./learners"

export const listLessons = async (ctx: Ctx) => (await ctx.db.all<Lesson>("lessons")).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))

/** The write for a drafted lesson, or for adding this correction to one that already says it. */
export async function lessonOps(ctx: Ctx, correction: Correction, context: LessonContext): Promise<{ ops: Op[]; lesson: Lesson | null }> {
  const draft = correction.reasonCode === "wrong_speaker" ? await repeatedMixUp(ctx, correction) : draftLesson(correction, context)
  return draft ? saveDraft(ctx, draft, [correction.id]) : { ops: [], lesson: null }
}

async function repeatedMixUp(ctx: Ctx, latest: Correction): Promise<LessonDraft | null> {
  const all = [...(await ctx.db.all<Correction>("corrections")).filter((c) => c.reasonCode === "wrong_speaker" && c.id !== latest.id), latest]
  return speakerLesson(all.map((c) => ({ text: c.note, to: c.after as Speaker, callId: c.callId })))
}

async function saveDraft(ctx: Ctx, draft: LessonDraft, from: string[]): Promise<{ ops: Op[]; lesson: Lesson | null }> {
  const same = similarLesson(draft, await listLessons(ctx))
  if (same) return { ops: [put("lessons", { ...same, fromCorrectionIds: [...new Set([...same.fromCorrectionIds, ...from])], updatedAt: ctx.now() })], lesson: null }
  const lesson: Lesson = { id: ctx.id("lesson"), ...draft, fromCorrectionIds: from, timesApplied: 0, active: true, approved: false, ...ctx.stamp() }
  return { ops: [put("lessons", lesson)], lesson }
}

/** Approving is what lets a lesson reach Gemini. My edit of the wording is what gets sent. */
export function approveLesson(ctx: Ctx, id: string, text: string): Promise<void> {
  return ctx.exclusive(async () => {
    const lesson = await ctx.db.get<Lesson>("lessons", id)
    if (lesson && text.trim()) await ctx.write([put("lessons", { ...lesson, text: text.trim(), approved: true, updatedAt: ctx.now() })])
  })
}
export function switchLesson(ctx: Ctx, id: string, active: boolean): Promise<void> {
  return ctx.exclusive(async () => {
    const lesson = await ctx.db.get<Lesson>("lessons", id)
    if (lesson) await ctx.write([put("lessons", { ...lesson, active, updatedAt: ctx.now() })])
  })
}
export const discardLesson = (ctx: Ctx, id: string) => ctx.exclusive(() => ctx.write([del("lessons", id)]))

export async function lessonsFor(ctx: Ctx, rubric: Rubric, purpose: CallPurpose | null, topics: readonly string[]): Promise<Lesson[]> {
  const criterionIds = rubric.criteria.filter((c) => !purpose || c.appliesTo.includes(purpose)).map((c) => c.id)
  return pickLessons(await listLessons(ctx), { purpose, criterionIds, topics })
}

/** The learner's stage at the time of a call, not today's (§11.1). */
const stageAt = (events: readonly OutcomeEvent[], when: string): LeadStage =>
  [...events].filter((e) => Date.parse(e.at) <= Date.parse(when)).sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0]?.stage ?? "unknown"

/** Similar calls from other learners, packed with this learner's own history and my lessons, within the word budget. */
export async function strategyMemory(ctx: Ctx, view: CallView, rubric: Rubric): Promise<PackedMemory> {
  const { call, review, transcript, learner } = view
  if (!review || !transcript) return packMemory({ history: [], lessons: [], examples: [] })
  const learners = new Map((await listLearners(ctx)).map((l) => [l.id, l]))
  const outcomes = await ctx.db.all<OutcomeEvent>("outcomes")
  const eventsOf = (id: string | null) => outcomes.filter((o) => o.learnerId === id)
  const target: LibraryCall = describe({ call, review, transcript }, { programmes: learner?.programmeInterest ?? [], stage: stageAt(eventsOf(call.learnerId), whenOf(call)) })

  const library: Candidate[] = []
  for (const other of await ctx.db.all<Call>("calls")) {
    if (other.id === call.id || !other.latestReviewId || (other.learnerId && other.learnerId === call.learnerId)) continue
    const evidence = await evidenceOfCall(ctx, other)
    const who: Learner | null = learners.get(other.learnerId ?? "") ?? null
    if (!evidence) continue
    const events = eventsOf(other.learnerId)
    library.push({ about: describe(evidence, { programmes: who?.programmeInterest ?? [], stage: stageAt(events, whenOf(other)) }), evidence, outcome: outcomeGroup(events, whenOf(other), ctx.nowMs()), hide: hideFor(who) })
  }

  const own = call.learnerId ? inOrder(await evidenceFor(ctx, call.learnerId)) : []
  const [questions, promises, playbook] = await Promise.all([
    call.learnerId ? ctx.db.by<"questions", Question>("questions", "learnerId", call.learnerId) : [], call.learnerId ? ctx.db.by<"promises", PromiseRecord>("promises", "learnerId", call.learnerId) : [], ctx.db.all<PlaybookItem>("playbook"),
  ])
  const purpose = purposeOf(call, review)
  return packMemory({
    history: learnerHistory(own, { questions, promises }, call.id, hideFor(learner), ctx.nowMs()),
    lessons: await lessonsFor(ctx, rubric, purpose, target.topics),
    examples: findSimilar(target, library),
    playbook: playbook.filter((p) => p.pinned && !p.retired).map((p) => ({ id: p.id, text: `${p.situation}: ${p.line}` })),
  }, view.settings.memoryBudgetWords)
}
