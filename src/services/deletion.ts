/** §4.8. Works out everything that goes, shows it, then removes it in one transaction. */
import type {
  AudioManifest, Batch, Call, Correction, Finding, Job, Learner, LearnerHypothesis, Lesson, Meeting, OutcomeEvent, Packet, PlaybookItem, PracticeAttempt, PromiseRecord, Question, Review, StrategistPlan, Transcript, TurnCheck, Waveform,
} from "../domain/types"
import { fail, ok, type Result } from "../domain/result"
import { audioChunkIds, del, put, type Op, type StoreName } from "../infra/db"
import type { Ctx } from "./context"
import { projectionOps } from "./learners"

export type DeletionPlan = {
  title: string
  /** What goes, in words, with counts. */
  lines: { label: string; count: number }[]
  ops: Op[]
}

export const BACKUP_NOTE = "Backups you made earlier still contain this. Delete those files too if you want it gone everywhere."

const LABELS: [string, StoreName[]][] = [
  ["calls", ["calls"]], ["transcripts", ["transcripts"]], ["reviews", ["reviews"]], ["findings", ["findings"]], ["strategies", ["plans"]], ["questions", ["questions"]], ["promises", ["promises"]], ["guesses about them", ["hypotheses"]],
  ["messages and pasted answers", ["packets", "jobs"]], ["corrections and checks", ["corrections", "checks"]], ["lessons learned only from this", ["lessons"]], ["playbook items quoting this", ["playbook"]], ["practice answers", ["practice"]],
  ["stored recordings", ["audio"]], ["waveforms", ["waveforms"]], ["meetings", ["meetings"]], ["outcomes", ["outcomes"]],
]

async function opsForCalls(ctx: Ctx, ids: readonly string[]): Promise<Op[]> {
  const gone = new Set(ids)
  const ops: Op[] = []
  const corrections = new Set<string>()
  for (const id of ids) {
    const by = <T extends { id: string }>(store: "transcripts" | "reviews" | "findings" | "plans" | "packets" | "jobs" | "corrections" | "checks" | "waveforms" | "audio") => ctx.db.by<typeof store, T>(store, "callId", id)
    const [transcripts, reviews, findings, plans, packets, jobs, fixes, checks, waves, audio] = await Promise.all([
      by<Transcript>("transcripts"), by<Review>("reviews"), by<Finding>("findings"), by<StrategistPlan>("plans"), by<Packet>("packets"), by<Job>("jobs"), by<Correction>("corrections"), by<TurnCheck>("checks"), by<Waveform>("waveforms"), by<AudioManifest>("audio"),
    ])
    const lists: [StoreName, { id: string }[]][] = [["transcripts", transcripts], ["reviews", reviews], ["findings", findings], ["plans", plans], ["packets", packets], ["jobs", jobs], ["corrections", fixes], ["checks", checks], ["waveforms", waves], ["audio", audio]]
    for (const [store, list] of lists) ops.push(...list.map((r) => del(store, r.id)))
    ops.push(...audio.flatMap((a) => audioChunkIds(a).map((c) => del("audio", c))), del("calls", id))
    fixes.forEach((c) => corrections.add(c.id))
    for (const job of jobs) {
      const batch = await ctx.db.get<Batch>("batches", job.batchId)
      if (batch) ops.push(batch.jobIds.length > 1 ? put("batches", { ...batch, jobIds: batch.jobIds.filter((j) => j !== job.id), updatedAt: ctx.now() }) : del("batches", batch.id))
    }
  }

  // Traces in other places: lessons, playbook lines, practice, and excerpts already packed into someone else's message.
  for (const lesson of await ctx.db.all<Lesson>("lessons")) {
    const left = lesson.fromCorrectionIds.filter((c) => !corrections.has(c))
    if (left.length === lesson.fromCorrectionIds.length) continue
    ops.push(left.length ? put("lessons", { ...lesson, fromCorrectionIds: left, updatedAt: ctx.now() }) : del("lessons", lesson.id))
  }
  for (const item of await ctx.db.all<PlaybookItem>("playbook")) {
    if (gone.has(item.source.callId)) ops.push(del("playbook", item.id))
    else if (item.counterExamples.some((c) => gone.has(c.callId))) ops.push(put("playbook", { ...item, counterExamples: item.counterExamples.filter((c) => !gone.has(c.callId)), updatedAt: ctx.now() }))
  }
  for (const p of await ctx.db.all<PracticeAttempt>("practice")) if (gone.has(p.sourceCallId)) ops.push(del("practice", p.id))
  for (const packet of await ctx.db.all<Packet>("packets")) {
    if (gone.has(packet.callId) || !packet.memorySnapshotIds.some((id) => gone.has(id))) continue
    ops.push(put("packets", { ...packet, text: null, memorySnapshotIds: packet.memorySnapshotIds.filter((id) => !gone.has(id)), updatedAt: ctx.now() }))
  }
  return ops
}

const describe = (title: string, ops: Op[]): DeletionPlan => {
  const removed = (store: StoreName) => ops.filter((o) => o.op === "delete" && o.store === store && !(store === "audio" && o.id.includes("."))).length
  return { title, ops, lines: LABELS.map(([label, stores]) => ({ label, count: stores.reduce((n, s) => n + removed(s), 0) })).filter((l) => l.count > 0) }
}

export async function planCallDeletion(ctx: Ctx, callId: string): Promise<DeletionPlan | null> {
  const call = await ctx.db.get<Call>("calls", callId)
  if (!call) return null
  const learner = call.learnerId ? await ctx.db.get<Learner>("learners", call.learnerId) : null
  const cue = learner && learner.contactState.source !== "me" && learner.contactState.source.callId === callId
  return describe("Delete this call", [
    ...(await opsForCalls(ctx, [callId])), ...(call.learnerId ? await projectionOps(ctx, call.learnerId, { without: [callId] }) : []),
    // "Don't call me" still holds after the recording of it is gone.
    ...(learner && cue ? [put("learners", { ...learner, contactState: { ...learner.contactState, source: "me" as const }, updatedAt: ctx.now() })] : []),
  ])
}

export async function planLearnerDeletion(ctx: Ctx, learnerId: string): Promise<DeletionPlan | null> {
  const learner = await ctx.db.get<Learner>("learners", learnerId)
  if (!learner) return null
  const calls = await ctx.db.by<"calls", Call>("calls", "learnerId", learnerId)
  const own = <T extends { id: string }>(store: "questions" | "promises" | "hypotheses" | "meetings" | "outcomes") => ctx.db.by<typeof store, T>(store, "learnerId", learnerId)
  const [questions, promises, hypotheses, meetings, outcomes] = await Promise.all([own<Question>("questions"), own<PromiseRecord>("promises"), own<LearnerHypothesis>("hypotheses"), own<Meeting>("meetings"), own<OutcomeEvent>("outcomes")])
  const lists: [StoreName, { id: string }[]][] = [["questions", questions], ["promises", promises], ["hypotheses", hypotheses], ["meetings", meetings], ["outcomes", outcomes]]
  const linked = (await ctx.db.all<Learner>("learners")).filter((l) => l.linkedLearnerIds.includes(learnerId))
  return describe(`Delete ${learner.alias} and everything about them`, [
    ...(await opsForCalls(ctx, calls.map((c) => c.id))), ...lists.flatMap(([store, list]) => list.map((r) => del(store, r.id))), del("learners", learnerId),
    ...linked.map((l) => put("learners", { ...l, linkedLearnerIds: l.linkedLearnerIds.filter((id) => id !== learnerId), updatedAt: ctx.now() })),
  ])
}

/** Plans again at the last moment, so nothing saved after the preview is left behind. */
export function runDeletion(ctx: Ctx, target: { kind: "call" | "learner"; id: string }): Promise<Result<null>> {
  return ctx.exclusive(async () => {
    const plan = target.kind === "call" ? await planCallDeletion(ctx, target.id) : await planLearnerDeletion(ctx, target.id)
    if (!plan) return fail("missing", "That's already gone.")
    await ctx.write(plan.ops)
    return ok(null)
  })
}
