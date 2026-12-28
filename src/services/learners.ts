/** Learners, and the cross-call records rebuilt from their reviews (Part 10). */
import { buildBrief, type Brief } from "../domain/learner/brief"
import { projectLearner, visibleQuestions, whenOf, type CallEvidence, type LearnerRecords } from "../domain/learner/merge"
import { questionStatus, type UnsureQuestion } from "../domain/learner/questions"
import { findStall, type Stall } from "../domain/learner/stall"
import { contactProposals, type ContactProposal } from "../domain/detect/detectors"
import { normalisePhone } from "../domain/filename"
import { aliasFor } from "../domain/ids"
import { fail, ok, type Result } from "../domain/result"
import { changedTurns } from "../domain/review"
import { promiseStateNow } from "../domain/state"
import { standingStrategy, type Strategy } from "../domain/strategy"
import type {
  Call, ContactState, Learner, LearnerHypothesis, OutcomeEvent, PromiseRecord, Question, QuestionStatus, Review, StrategistPlan, Transcript,
} from "../domain/types"
import { del, put, type Op } from "../infra/db"
import type { Ctx } from "./context"

export const OPEN_CONTACT = (since: string): ContactState => ({ state: "open", channel: null, since, source: "me", resumeAt: null })

export const listLearners = (ctx: Ctx) => ctx.db.all<Learner>("learners")
export const getLearner = (ctx: Ctx, id: string | null) => (id ? ctx.db.get<Learner>("learners", id) : Promise.resolve(null))

export type LearnerRow = { learner: Learner; lastCall: string | null; calls: number; openQuestions: number; iOwe: number; pastDue: number }

/** Everyone, most recent call first, with what's still open between us. */
export async function learnerRows(ctx: Ctx): Promise<LearnerRow[]> {
  const [learners, calls, questions, promises] = await Promise.all([listLearners(ctx), ctx.db.all<Call>("calls"), ctx.db.all<Question>("questions"), ctx.db.all<PromiseRecord>("promises")])
  const now = ctx.nowMs()
  const group = <T extends { learnerId: string | null }>(list: readonly T[]) => {
    const by = new Map<string, T[]>()
    for (const x of list) if (x.learnerId) by.set(x.learnerId, [...(by.get(x.learnerId) ?? []), x])
    return (id: string) => by.get(id) ?? []
  }
  const [callsOf, questionsOf, promisesOf] = [group(calls), group(visibleQuestions(questions)), group(promises)]
  return learners.map((learner): LearnerRow => {
    const mine = callsOf(learner.id)
    const owed = promisesOf(learner.id).filter((p) => p.owner === "counsellor" && p.basis === "promise").map((p) => promiseStateNow(p, now))
    return {
      learner, calls: mine.length, lastCall: mine.map(whenOf).sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null,
      openQuestions: questionsOf(learner.id).filter((q) => !["answered", "withdrawn"].includes(questionStatus(q))).length,
      iOwe: owed.filter((s) => s === "agreed" || s === "proposed" || s === "overdue").length, pastDue: owed.filter((s) => s === "overdue").length,
    }
  }).sort((a, b) => Date.parse(b.lastCall ?? "0") - Date.parse(a.lastCall ?? "0"))
}

export async function newLearner(ctx: Ctx, details: { displayName?: string | null; phone?: string | null; alias?: string } = {}): Promise<Learner> {
  const all = await listLearners(ctx)
  const highest = Math.max(0, ...all.map((l) => Number(/^R-(\d+)$/.exec(l.alias)?.[1] ?? 0)))
  const phone = details.phone ? normalisePhone(details.phone) : null
  return {
    id: ctx.id("learner"), displayName: details.displayName?.trim() || null, alias: details.alias ?? aliasFor(highest + 1),
    phoneIndex: phone ? await ctx.db.code("phone", phone) : null, phoneLast4: phone?.slice(-4) ?? null, lsqLeadId: null, leadIndex: null,
    programmeInterest: [], universitiesDiscussed: [], stage: "unknown", stageSource: "me", tags: [], contactState: OPEN_CONTACT(ctx.now()), notes: "", linkedLearnerIds: [], hidden: [], dismissedCues: [], ...ctx.stamp(),
  }
}

/** A number can belong to two people in a family, so this returns everyone and never picks (§5.1). */
export async function learnersByPhone(ctx: Ctx, phone: string): Promise<Learner[]> {
  const digits = normalisePhone(phone)
  return digits ? ctx.db.by<"learners", Learner>("learners", "phoneIndex", await ctx.db.code("phone", digits)) : []
}

/** Everything this learner's records are built from. `replace` swaps in versions that aren't saved yet. */
export async function evidenceFor(ctx: Ctx, learnerId: string, replace: readonly CallEvidence[] = []): Promise<CallEvidence[]> {
  const calls = await ctx.db.by<"calls", Call>("calls", "learnerId", learnerId)
  const loaded = await Promise.all(calls.filter((c) => !replace.some((r) => r.call.id === c.id)).map((call) => evidenceOfCall(ctx, call)))
  return [...loaded.filter((e) => e !== null), ...replace.filter((r) => r.call.learnerId === learnerId)]
}

/** What stands of a strategy after every fix since it was written. */
export async function strategyNow(ctx: Ctx, plan: StrategistPlan | null, transcript: Transcript): Promise<Strategy | null> {
  if (!plan) return null
  const from = (t: Transcript) => t.revision === plan.transcriptRevision && !changedTurns(plan, t).length
  // Undoing an import can start the numbering again, so the lines it was written from have to match too.
  const built = from(transcript) ? transcript : (await ctx.db.by<"transcripts", Transcript>("transcripts", "callId", plan.callId)).find(from) ?? null
  return standingStrategy(plan, built, transcript)
}

/** `plan` is the saved record, only for writing it back. Everything shown or built from it uses `strategy`. */
export async function evidenceOfCall(ctx: Ctx, call: Call): Promise<(CallEvidence & { plan: StrategistPlan | null }) | null> {
  const review = call.latestReviewId ? await ctx.db.get<Review>("reviews", call.latestReviewId) : null
  const transcript = review ? await ctx.db.get<Transcript>("transcripts", review.transcriptId) : null
  if (!review || !transcript) return null
  const plan = review.strategistPlanId ? await ctx.db.get<StrategistPlan>("plans", review.strategistPlanId) : null
  return { call, review, transcript, plan, strategy: await strategyNow(ctx, plan, transcript) }
}

async function savedRecords(ctx: Ctx, learnerId: string): Promise<LearnerRecords> {
  const [questions, promises, hypotheses] = await Promise.all([
    ctx.db.by<"questions", Question>("questions", "learnerId", learnerId),
    ctx.db.by<"promises", PromiseRecord>("promises", "learnerId", learnerId),
    ctx.db.by<"hypotheses", LearnerHypothesis>("hypotheses", "learnerId", learnerId),
  ])
  return { questions, promises, hypotheses }
}

/**
 * The writes that bring a learner's records up to date. They go into the same transaction as whatever caused them, so
 * a review can't be saved without its effect on the learner (§10).
 */
export async function projectionOps(ctx: Ctx, learnerId: string, options: { replace?: readonly CallEvidence[]; without?: readonly string[]; edit?: (r: LearnerRecords) => LearnerRecords } = {}): Promise<Op[]> {
  const saved = await savedRecords(ctx, learnerId)
  const existing = options.edit ? options.edit(saved) : saved
  const evidence = (await evidenceFor(ctx, learnerId, options.replace)).filter((e) => !options.without?.includes(e.call.id))
  const next = projectLearner(learnerId, evidence, existing, ctx.now())
  const ops: Op[] = []
  for (const store of ["questions", "promises", "hypotheses"] as const) {
    const keep = new Set(next[store].map((r) => r.id))
    ops.push(...next[store].map((r) => put(store, r)), ...saved[store].filter((r) => !keep.has(r.id)).map((r) => del(store, r.id)))
  }
  return ops
}

/** Every learner's records, from scratch. Used after a merge. */
export async function rebuildAll(ctx: Ctx): Promise<void> {
  for (const learner of await listLearners(ctx)) await ctx.exclusive(async () => ctx.write(await projectionOps(ctx, learner.id)))
}

export type LearnerView = {
  learner: Learner
  calls: CallEvidence[]
  /** Includes calls that aren't reviewed yet. */
  allCalls: Call[]
  records: LearnerRecords
  unsure: UnsureQuestion[]
  outcomes: OutcomeEvent[]
  brief: Brief
  stall: Stall | null
  proposals: (ContactProposal & { callId: string; at: string })[]
}

export async function learnerView(ctx: Ctx, id: string): Promise<LearnerView | null> {
  const learner = await getLearner(ctx, id)
  if (!learner) return null
  const [saved, calls, allCalls, outcomes] = await Promise.all([savedRecords(ctx, id), evidenceFor(ctx, id), ctx.db.by<"calls", Call>("calls", "learnerId", id), ctx.db.by<"outcomes", OutcomeEvent>("outcomes", "learnerId", id)])
  const now = ctx.nowMs()
  const { unsure } = projectLearner(id, calls, saved, ctx.now())
  return {
    learner, calls, allCalls, unsure, outcomes,
    records: { ...saved, questions: visibleQuestions(saved.questions) },
    brief: buildBrief({ learner, calls, records: saved, now }),
    stall: findStall({ calls, questions: visibleQuestions(saved.questions), promises: saved.promises, outcomes, now }),
    proposals: openProposals(learner, calls),
  }
}

/** Cues I haven't answered yet, and only those said after the state I last confirmed. */
export function openProposals(learner: Learner, calls: readonly CallEvidence[]): LearnerView["proposals"] {
  return calls.flatMap(({ call, transcript }) => contactProposals(transcript.turns).map((p) => ({ ...p, callId: call.id, at: whenOf(call) })))
    .filter((p) => !learner.dismissedCues.includes(`${p.callId}:${p.turnId}`))
    .filter((p) => p.state !== "open" && (learner.contactState.source === "me" ? learner.contactState.state === "open" || Date.parse(p.at) > Date.parse(learner.contactState.since) : `${learner.contactState.source.callId}:${learner.contactState.source.turnId}` !== `${p.callId}:${p.turnId}` && Date.parse(p.at) >= Date.parse(learner.contactState.since)))
}

// ---------------------------------------------------------------- My edits

const edit = (ctx: Ctx, id: string, change: (learner: Learner) => Partial<Learner>): Promise<Result<Learner>> => ctx.exclusive(async () => {
  const learner = await getLearner(ctx, id)
  if (!learner) return fail("missing", "That learner no longer exists.")
  const next = { ...learner, ...change(learner), updatedAt: ctx.now() }
  await ctx.write([put("learners", next)])
  return ok(next)
})

export const updateLearner = (ctx: Ctx, id: string, change: Partial<Pick<Learner, "displayName" | "alias" | "notes" | "hidden" | "programmeInterest" | "stage" | "tags">>) =>
  edit(ctx, id, () => ({ ...change, ...(change.stage ? { stageSource: "me" as const } : {}) }))

export async function setPhone(ctx: Ctx, id: string, phone: string): Promise<Result<Learner>> {
  const digits = normalisePhone(phone)
  if (phone.trim() && !digits) return fail("bad_phone", "That isn't a 10-digit number.")
  const phoneIndex = digits ? await ctx.db.code("phone", digits) : null
  return edit(ctx, id, () => ({ phoneIndex, phoneLast4: digits?.slice(-4) ?? null }))
}

/** Only I set a contact state. A cue from a call is just a suggestion until this runs (§8.1). */
export const setContactState = (ctx: Ctx, id: string, state: Pick<ContactState, "state" | "channel" | "source" | "resumeAt"> & { since?: string }) =>
  edit(ctx, id, () => ({ contactState: { since: ctx.now(), ...state } }))

export const dismissCue = (ctx: Ctx, id: string, callId: string, turnId: string) =>
  edit(ctx, id, (l) => ({ dismissedCues: [...new Set([...l.dismissedCues, `${callId}:${turnId}`])] }))

const editRecords = (ctx: Ctx, learnerId: string, change: (r: LearnerRecords) => LearnerRecords) =>
  ctx.exclusive(async () => ctx.write(await projectionOps(ctx, learnerId, { edit: change })))

export const setQuestionStatus = (ctx: Ctx, learnerId: string, id: string, status: QuestionStatus | null) =>
  editRecords(ctx, learnerId, (r) => ({ ...r, questions: r.questions.map((q) => (q.id === id ? { ...q, myOverride: status } : q)) }))

/** "Yes, that's the same question." */
export const mergeQuestion = (ctx: Ctx, learnerId: string, id: string, into: string) =>
  editRecords(ctx, learnerId, (r) => ({ ...r, questions: r.questions.map((q) => (q.id === id ? { ...q, mergedInto: into } : q)) }))

export const setPromiseState = (ctx: Ctx, learnerId: string, id: string, state: PromiseRecord["myState"]) =>
  editRecords(ctx, learnerId, (r) => ({
    ...r, promises: r.promises.map((p) => (p.id === id ? { ...p, myState: state, completion: state === "done" ? { at: ctx.now(), how: "me" as const, evidence: null } : null } : p)),
  }))

export const setHypothesis = (ctx: Ctx, learnerId: string, id: string, mine: LearnerHypothesis["mine"]) =>
  editRecords(ctx, learnerId, (r) => ({ ...r, hypotheses: r.hypotheses.map((h) => (h.id === id ? { ...h, mine } : h)) }))
