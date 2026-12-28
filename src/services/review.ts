/** One exchange with Gemini, by hand: build the message, take the answer, check it, save what holds up (§6.1, §6.2). */
import { buildRepairMessage, buildReviewPacket, buildStrategyPacket, buildTranscribePacket, PROMPT_FOR, STEP, type BuiltPacket } from "../domain/packet/build"
import { checkIdentity, parseParts, tooLarge, type AnswerShape, type IdentityProblem } from "../domain/packet/parse"
import { hideFor, redact, restoreQuote } from "../domain/packet/redact"
import { DETECTOR_VERSION } from "../domain/detect/detectors"
import { assembleReview, fingerprint, judgedFrom, purposeOf, recompute, verdictsIn } from "../domain/review"
import { fail, ok, type Result } from "../domain/result"
import { rolesOk } from "../domain/score"
import { canStartWaiting, nextCallStatus, nextJobState, resumeJob, type CallEvent, type JobEvent } from "../domain/state"
import { citedLines } from "../domain/strategy"
import { DAY_MS, showDay, toIstIso } from "../domain/time"
import {
  SCHEMA_VERSION, type AuditEvent, type Call, type CallStatus, type Correction, type CorrectionReason, type ExchangeStage, type Finding, type FlagState, type IntegrityFlag, type Job, type Learner, type Lesson, type MyRating,
  type Packet, type Review, type ReviewSource, type Settings, type StrategistPlan, type Transcript, type ValidationReport,
} from "../domain/types"
import { applyRepair, readReviewBody, readStrategyBody, readTranscriptBody } from "../domain/validate/answer"
import { rejected, Reporter } from "../domain/validate/report"
import { ANSWER_SCHEMA_VERSION } from "../domain/validate/schema"
import { decisionNow } from "../domain/validate/review"
import { checkStrategy, planIsEmpty } from "../domain/validate/strategy"
import { buildTranscript } from "../domain/validate/transcript"
import { criterionById } from "../domain/rubric"
import { sha256Hex } from "../infra/crypto"
import { del, put, type Op } from "../infra/db"
import { callView, learnerNames, reviewOps, type CallView } from "./calls"
import type { Ctx } from "./context"
import { isSampleTranscript, sampleFor } from "./demo"
import { OPEN_CONTACT, projectionOps } from "./learners"
import { lessonOps, lessonsFor, strategyMemory } from "./memory"
import { judgedRevision } from "./revisions"
import { activeRubric } from "./rubrics"

const KEEP_TEXT_MS = 7 * DAY_MS
const SHAPE: Record<ExchangeStage, AnswerShape> = { transcribe: "transcribe", review: "combined", review_text: "review", strategy: "strategy" }
/** In Review mode a long answer may arrive as a transcript, then a review. */
const STEPS: Record<ExchangeStage, string[]> = { transcribe: ["transcribe"], review: ["review_with_transcript", "transcribe", "review"], review_text: ["review"], strategy: ["strategist"] }

const step = <T extends string>(r: { ok: true; value: T } | { ok: false; message: string }, from: T): T => (r.ok ? r.value : from)
const moveJob = (job: Job, ...events: JobEvent[]): Job => events.reduce((j, e) => ({ ...j, state: step(nextJobState(j.state, e), j.state) }), job)
const moveCall = (status: CallStatus, ...events: CallEvent[]) => events.reduce((s, e) => step(nextCallStatus(s, e), s), status)

// ---------------------------------------------------------------- Building a message

/**
 * Returns the message for this stage. Asking twice returns the same one, so a double click can't make two (§5.15). If
 * something it depends on has changed since, an uncopied message is refreshed and a copied one is replaced.
 */
export function preparePacket(ctx: Ctx, callId: string, stage: ExchangeStage): Promise<Result<Packet>> {
  return ctx.exclusive(async () => {
    const view = await callView(ctx, callId)
    if (!view?.job) return fail("missing", "That call no longer exists.")
    const { call, transcript, review } = view
    if (call.status === "skipped" || call.status === "duplicate") return fail("skipped", "This call is set aside. Bring it back first.")
    if (stage === "review_text" && !transcript) return fail("no_transcript", "There is no transcript yet. Transcribe the call first.")
    if (stage === "review_text" && !transcript?.speakerConfirmed) return fail("speakers", "Check who is speaking first. The review is judged on these labels.")
    if (stage === "strategy" && (!review || !transcript)) return fail("no_review", "Strategy needs an accepted review. Review the call first.")

    const rubric = await activeRubric(ctx)
    const sourceRevision = stage === "review" || stage === "transcribe" ? 0 : transcript?.revision ?? 0
    const lessons = stage === "review" || stage === "review_text" ? await lessonsFor(ctx, rubric, call.purposeOverride ?? call.purpose, []) : []
    const memory = stage === "strategy" ? await strategyMemory(ctx, view, rubric) : null
    const hide = hideFor(view.learner)
    const build = (packetId: string): BuiltPacket => {
      const ids = { packetId, callId, sourceRevision, rubricVersion: rubric.version }
      if (stage === "transcribe") return buildTranscribePacket(ids)
      if (stage === "strategy" && review && transcript && memory) {
        return buildStrategyPacket({ ids, transcript, review, purpose: purposeOf(call, review), contact: view.learner?.contactState ?? OPEN_CONTACT(ctx.now()), now: ctx.nowMs(), hide, memory })
      }
      return buildReviewPacket({ ids, rubric, lessons, transcript: stage === "review_text" ? transcript : null, hide })
    }

    const current = view.packet
    if (current && current.stage === stage && !current.usedAt && current.text && current.sourceRevision === sourceRevision) {
      const fresh = build(current.id)
      const textHash = await sha256Hex(fresh.text)
      if (textHash === current.textHash) return ok(current)
      if (!current.copiedAt) {
        const refreshed: Packet = { ...current, ...fresh, textHash, rubricVersion: rubric.version, memorySnapshotIds: memory?.snapshotIds ?? lessons.map((l) => l.id), updatedAt: ctx.now() }
        await ctx.write([put("packets", refreshed)])
        return ok(refreshed)
      }
    }

    const id = ctx.id("packet")
    const built = build(id)
    const job = view.job.state === "paused" ? { ...view.job, state: step(resumeJob(view.job), view.job.state), pausedFrom: null } : view.job
    const packet: Packet = {
      id, callId, jobId: job.id, stage, attempt: job.attempts + 1, route: "gemini_app", sourceRevision, promptVersion: PROMPT_FOR[stage], rubricVersion: rubric.version, answerFormat: ANSWER_SCHEMA_VERSION, schemaVersion: SCHEMA_VERSION, ...built,
      textHash: await sha256Hex(built.text), textDropsAt: toIstIso(ctx.nowMs() + KEEP_TEXT_MS), memorySnapshotIds: memory?.snapshotIds ?? lessons.map((l) => l.id), copiedAt: null, usedAt: null, repairsUsed: 0,
      createdAt: ctx.now(), updatedAt: ctx.now(),
    }
    const next: Job = { ...moveJob(job.state === "failed" ? moveJob(job, "retry") : job, "build_packet"), attempts: job.attempts + 1, packetId: id, parts: [], partsDropAt: null, lastError: null, updatedAt: ctx.now() }
    await ctx.write([put("packets", packet), put("jobs", next)])
    return ok(packet)
  })
}

/** Notes that I copied something, before it goes anywhere. The log has no content, only what, when and which call. */
export function markCopied(ctx: Ctx, packetId: string, what: "packet_copied" | "repair_copied" | "continuation_copied"): Promise<Result<null>> {
  return ctx.exclusive(async () => {
    const packet = await ctx.db.get<Packet>("packets", packetId)
    const job = packet && (await ctx.db.get<Job>("jobs", packet.jobId))
    if (!packet || !job) return fail("missing", "That message no longer exists.")
    const jobs = await ctx.db.all<Job>("jobs")
    if (!canStartWaiting(job.id, jobs)) {
      const other = jobs.find((j) => j.id !== job.id && j.state === "waiting_for_answer")
      return fail("busy", `${await nameOfCall(ctx, other?.callId ?? "")} is still waiting for its answer. Paste that first, or set it aside.`, other?.callId ?? "")
    }
    const event: AuditEvent = { id: ctx.id("audit"), at: ctx.now(), what, callId: packet.callId, packetId, route: packet.route, ...ctx.stamp() }
    const lessons = what === "packet_copied" && !packet.copiedAt ? (await ctx.db.all<Lesson>("lessons")).filter((l) => packet.memorySnapshotIds.includes(l.id)) : []
    await ctx.write([
      put("audit", event), put("packets", { ...packet, copiedAt: packet.copiedAt ?? ctx.now(), updatedAt: ctx.now() }),
      ...(packet.usedAt ? [] : [put("jobs", { ...moveJob(job, "copy"), updatedAt: ctx.now() })]), ...lessons.map((l) => put("lessons", { ...l, timesApplied: l.timesApplied + 1 })),
    ])
    return ok(null)
  })
}

/** Puts a waiting call to one side so another can go first. It picks up exactly where it was. */
export function setAside(ctx: Ctx, callId: string): Promise<Result<null>> {
  return ctx.exclusive(async () => {
    const [job] = await ctx.db.by<"jobs", Job>("jobs", "callId", callId)
    if (!job) return fail("missing", "That call no longer exists.")
    const paused = nextJobState(job.state, "pause")
    if (paused.ok) await ctx.write([put("jobs", { ...job, state: paused.value, pausedFrom: job.state, updatedAt: ctx.now() })])
    return ok(null)
  })
}

export async function nameOfCall(ctx: Ctx, callId: string): Promise<string> {
  const call = await ctx.db.get<Call>("calls", callId)
  if (!call) return "Another call"
  const learner = call.learnerId ? await ctx.db.get<Learner>("learners", call.learnerId) : null
  return `${learner?.alias ?? "The unlinked call"}${call.startedAt ? ` (${showDay(call.startedAt)})` : ""}`
}

// ---------------------------------------------------------------- Taking an answer

export type Submitted =
  /** Nothing was saved and nothing changed. */
  | { kind: "rejected"; message: string }
  | { kind: "needs_more"; have: string; ask: string }
  | { kind: "accepted"; stage: ExchangeStage; report: ValidationReport; repair: string | null }

/** The first part of a cut-off answer is already saved, so closing Relay in between loses nothing. */
export function unfinished({ job, packet }: Pick<CallView, "job" | "packet">): Submitted | null {
  if (!job?.parts.length || !packet || packet.usedAt) return null
  const parsed = parseParts(job.parts, SHAPE[packet.stage])
  return parsed.kind === "needs_more" ? { kind: "needs_more", have: parsed.have, ask: parsed.ask } : null
}

export function submitAnswer(ctx: Ctx, callId: string, text: string, model: string | null = null): Promise<Result<Submitted>> {
  return ctx.exclusive(async () => {
    if (tooLarge(text)) return ok({ kind: "rejected" as const, message: "That's over 2 MB, far longer than any answer. Nothing was read. Copy only Gemini's reply." })
    const view = await callView(ctx, callId)
    if (!view?.job || !view.packet) return fail("no_packet", "Copy the message for Gemini first, then paste its answer here.")
    const { job, packet } = view
    if (packet.usedAt) return ok(await takeRepair(ctx, view, packet, text))

    const parts = [...job.parts, text]
    const parsed = parseParts(parts, SHAPE[packet.stage])
    if (parsed.kind === "unreadable") return ok({ kind: "rejected" as const, message: parsed.message })
    const wrong = checkIdentity(parsed.value, { packetId: packet.id, callId, steps: STEPS[packet.stage], sourceRevision: packet.sourceRevision, promptVersion: packet.promptVersion, rubricVersion: packet.rubricVersion })
    if (wrong) return ok({ kind: "rejected" as const, message: await explainIdentity(ctx, wrong, callId) })
    if (ctx.mode === "demo") {
      const own = sampleFor(view.call.source.fileName)
      if (!own || !isSampleTranscript(parsed.value, own)) return ok({ kind: "rejected" as const, message: "The demo only takes answers about its own sample calls, so nothing real can end up here. Nothing was changed." })
    }
    if (packet.sourceRevision > 0 && view.transcript?.revision !== packet.sourceRevision) {
      return ok({ kind: "rejected" as const, message: "You corrected the transcript after copying this message, so this answer is about the old words. Copy the new message and ask again." })
    }
    if (parsed.kind === "needs_more") {
      await ctx.write([put("jobs", { ...job, parts, updatedAt: ctx.now() })])
      return ok({ kind: "needs_more" as const, have: parsed.have, ask: parsed.ask })
    }
    // Saved before it is checked: if the browser closes now, unlocking picks this up again (finishPending).
    const received: Job = { ...moveJob(job, "answer"), parts, updatedAt: ctx.now() }
    await ctx.write([put("jobs", received)])
    return ok(await accept(ctx, { ...view, job: received }, packet, parsed.value, model))
  })
}

/** An answer that was pasted but not checked, because the page closed in between. */
export async function finishPending(ctx: Ctx): Promise<number> {
  const waiting = (await ctx.db.all<Job>("jobs")).filter((j) => (j.state === "answer_received" || j.state === "validating") && j.parts.length)
  for (const job of waiting) {
    await ctx.exclusive(async () => {
      const view = await callView(ctx, job.callId)
      const parsed = view?.packet && parseParts(job.parts, SHAPE[view.packet.stage])
      if (view?.job && view.packet && !view.packet.usedAt && parsed && parsed.kind === "complete") await accept(ctx, { ...view, job: view.job }, view.packet, parsed.value, null)
      else await ctx.write([put("jobs", { ...job, state: "waiting_for_answer", parts: [], updatedAt: ctx.now() })])
    })
  }
  return waiting.length
}

async function explainIdentity(ctx: Ctx, wrong: IdentityProblem, callId: string): Promise<string> {
  const same = "Nothing was changed."
  if (wrong.field === "missing") return `This answer doesn't carry this call's codes, so Relay can't tell which call it is about. ${same} Ask Gemini to send the whole JSON again, starting with "packetId".`
  if (wrong.field === "packetId" || wrong.field === "callId") {
    const other = wrong.field === "packetId" ? await ctx.db.get<Packet>("packets", wrong.got) : null
    const about = other?.callId ?? (wrong.field === "callId" ? wrong.got : null)
    if (about && about !== callId) return `This is the answer for ${await nameOfCall(ctx, about)}, not this call. ${same}`
    if (other) return `This answers an earlier message for this call. ${same} Paste the answer to the latest message, or copy the message again.`
    return `This answer is for a different message. ${same} Check that you copied from the right Gemini chat.`
  }
  if (wrong.field === "sourceRevision") return `This answer is about an earlier version of the transcript. ${same} Copy the message again.`
  return `This answer is for a different step (${wrong.got}). ${same}`
}

/** From here on the answer is the right one. Whatever checks out is saved in one transaction. */
async function accept(ctx: Ctx, view: CallView & { job: Job }, packet: Packet, value: Record<string, unknown>, model: string | null): Promise<Submitted> {
  if (packet.stage === "strategy") return acceptStrategy(ctx, view, packet, value, model)
  const { call, job } = view
  const rubric = await activeRubric(ctx)
  const received = moveCall(call.status, "paste", "validate")
  const refuse = async (report: ValidationReport): Promise<Submitted> => {
    // An earlier good review stays exactly as it was (§6.2, F12).
    const status = view.review ? moveCall(received, "fail", "keep_previous") : moveCall(received, "fail")
    const message = report.rejections.map((r) => r.detail).join(" ")
    await ctx.write([put("calls", { ...call, status, updatedAt: ctx.now() }), put("jobs", { ...moveJob(job, "validate", "ask_repair"), parts: [], lastError: message, updatedAt: ctx.now() })])
    return { kind: "rejected", message: `${message} Nothing in this call was changed. Ask Gemini again in the same chat, or copy the message into a new one.` }
  }

  // --- The transcript: new from Gemini, or the one I already checked.
  let transcript = view.transcript
  const tReport = new Reporter()
  if (packet.stage !== "review_text") {
    const { body, found } = readTranscriptBody(packet.stage === "transcribe" ? value : value.transcript)
    const built = body && buildTranscript(body, call.durationSec, transcript?.turns ?? null, tReport)
    if (!built) return refuse(rejected("no_transcript", [...found.rejections, ...tReport.rejections].map((r) => r.detail).join(" ") || "The transcript couldn't be read."))
    tReport.fixes.push(...found.fixes)
    tReport.rejections.push(...found.rejections)
    transcript = { id: ctx.id("transcript"), callId: call.id, revision: (view.transcript?.revision ?? 0) + 1, origin: "gemini_app", speakerConfirmed: false, ...built, ...ctx.stamp() }
  }
  if (!transcript) return refuse(rejected("no_transcript", "There is no transcript to review."))
  const used: Op[] = [put("packets", { ...packet, usedAt: ctx.now(), updatedAt: ctx.now() })]
  const partsDropAt = toIstIso(ctx.nowMs() + KEEP_TEXT_MS)
  const durationSec = call.durationSec ?? transcript.heard.lastSec

  if (packet.stage === "transcribe") {
    await ctx.write([...used, put("transcripts", transcript), put("calls", { ...call, durationSec, latestTranscriptId: transcript.id, status: moveCall(received, "pass_needs_speakers"), updatedAt: ctx.now() }), put("jobs", { ...moveJob(job, "validate", "next_exchange"), partsDropAt, updatedAt: ctx.now() })])
    return { kind: "accepted", stage: "transcribe", report: tReport.toReport(null), repair: null }
  }

  // --- The review.
  const gMap = packet.gMap ?? transcript.gMap
  const { source, found, usable } = readReviewBody(packet.stage === "review" ? value.review : value, gMap)
  if (!usable) return refuse(rejected("no_review", `Too much of the review is missing or broken to use: ${source.unavailable.join(", ")}.`))
  // Quotes of hidden words come back as [LEARNER]; put the real words back before they are matched.
  const restored = packet.tokens.length ? restoreSource(source, transcript, packet) : source
  const formatReport = { fixes: [...tReport.fixes, ...found.fixes], rejections: [...tReport.rejections, ...found.rejections] }
  const inputs = { transcript, judged: transcript, rubric, call, learnerNames: learnerNames(view.learner), now: ctx.now() }
  let review = assembleReview({ id: ctx.id("review"), callId: call.id, packetId: packet.id, route: packet.route, model, source: restored, formatReport, createdAt: ctx.now(), reviewerPrompt: packet.promptVersion, strategistPrompt: null }, inputs, null)
  const sameWords = packet.stage === "review_text" && view.review !== null
  if (sameWords && view.review) {
    // Same transcript, so my earlier decisions about it still mean something.
    const mine = view.review
    review = recompute({
      ...review, strategistPlanId: mine.strategistPlanId, moments: [], momentVerdicts: verdictsIn(mine),
      ratings: review.ratings.map((r) => ({ ...r, myOverride: mine.ratings.find((x) => x.criterionId === r.criterionId)?.myOverride ?? null })), flags: mine.flags,
    }, inputs)
  }
  const repair = repairFor(packet, view.settings, review.validation, transcript, gMap)
  review.validation.repairMessage = repair

  const sure = transcript.speakerConfirmed || (view.settings.trustConfidentSpeakers && rolesOk(transcript))
  const ready: Call = { ...call, durationSec, latestReviewId: review.id, latestTranscriptId: transcript.id, status: received }
  const saved = await reviewOps(ctx, { call: ready, review, transcript, plan: sameWords ? view.plan : null, learner: view.learner, event: sure ? "pass" : "pass_needs_speakers" })
  const old = view.review && view.review.id !== review.id ? view.review : null
  await ctx.write([
    ...used, ...(packet.stage === "review" ? [put("transcripts", transcript)] : []), ...saved.ops,
    ...(old ? [put("reviews", { ...old, status: "superseded", updatedAt: ctx.now() }), ...(await ctx.db.by<"findings", Finding>("findings", "reviewId", old.id)).map((f) => del("findings", f.id))] : []),
    put("jobs", { ...moveJob(job, "validate", "accept"), partsDropAt, lastError: null, updatedAt: ctx.now() }),
  ])
  return { kind: "accepted", stage: packet.stage, report: saved.review.validation, repair }
}

function restoreSource(source: ReviewSource, transcript: Transcript, packet: Packet): ReviewSource {
  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(walk)
    if (typeof value !== "object" || value === null) return value
    const o = value as Record<string, unknown>
    if (typeof o.turnId === "string" && typeof o.quote === "string") return { ...o, quote: restoreQuote(o.quote, o.turnId, transcript.turns, packet.tokens) }
    return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, walk(v)]))
  }
  return walk(source) as ReviewSource
}

function repairFor(packet: Packet, settings: Settings, report: ValidationReport, transcript: Transcript, gMap: Record<string, string>): string | null {
  if (packet.repairsUsed >= settings.repairRounds || !report.rejections.length) return null
  const gNumbers = Object.fromEntries(Object.entries(gMap).filter(([, t]) => transcript.turns.some((x) => x.id === t)).map(([g, t]) => [t, g]))
  return buildRepairMessage({ ids: { packetId: packet.id, callId: packet.callId, sourceRevision: packet.sourceRevision, rubricVersion: packet.rubricVersion }, stage: packet.stage, problems: report.rejections, gNumbers })
}

/** A second answer for a message that was already used: only a repair is allowed, and only as often as I set (§6.2). */
async function takeRepair(ctx: Ctx, view: CallView, packet: Packet, text: string): Promise<Submitted> {
  const { review, transcript, settings } = view
  if (packet.stage === "transcribe") return { kind: "rejected", message: "This transcript is already in. To transcribe again, start a new message." }
  if (packet.repairsUsed >= settings.repairRounds) return { kind: "rejected", message: "This message already has an accepted answer and its repair. To review the call again, start a new message." }
  const parsed = parseParts([text], packet.stage === "strategy" ? "strategy" : "review")
  if (parsed.kind !== "complete") return { kind: "rejected", message: parsed.kind === "unreadable" ? parsed.message : "The repair answer is cut off. The review is unchanged. Ask Gemini to send it again." }
  const wrong = checkIdentity(parsed.value, { packetId: packet.id, callId: packet.callId, steps: [STEP[packet.stage], "review", "repair", "strategy"], sourceRevision: packet.sourceRevision, promptVersion: packet.promptVersion, rubricVersion: packet.rubricVersion })
  if (wrong) return { kind: "rejected", message: await explainIdentity(ctx, wrong, packet.callId) }
  const spent: Packet = { ...packet, repairsUsed: packet.repairsUsed + 1, updatedAt: ctx.now() }
  if (packet.stage === "strategy") return acceptStrategy(ctx, view, spent, parsed.value, null)
  if (!review || !transcript || review.packetId !== packet.id) return { kind: "rejected", message: "The review this would repair is gone. Start a new message." }

  const gMap = packet.gMap ?? transcript.gMap
  const fixed = applyRepair(review.source, parsed.value, gMap)
  if (!fixed.repaired.length) return { kind: "rejected", message: "This answer has none of the parts that were asked for. The review is unchanged." }
  // Gemini repairs its answer in the words it was given, so the repair is judged on those too, not on what I corrected since.
  const given = (await judgedRevision(ctx, review, transcript)) ?? transcript
  const source = packet.tokens.length ? restoreSource(fixed.source, given, packet) : fixed.source
  const touched = (path: string) => fixed.repaired.some((s) => path === s || path.startsWith(`${s}.`) || path.startsWith(`${s}[`))
  const formatReport = { fixes: [...review.formatReport.fixes.filter((l) => !touched(l.path)), ...fixed.found.fixes], rejections: [...review.formatReport.rejections.filter((l) => !touched(l.path)), ...fixed.found.rejections] }
  const next: Review = { ...review, source, formatReport, judged: judgedFrom({ source }, given) }
  const saved = await reviewOps(ctx, { call: view.call, review: next, transcript, plan: view.plan, learner: view.learner })
  // What still needs repair is what's wrong in those same words. What went with a correction of mine isn't Gemini's mistake.
  const asGiven = recompute(next, { transcript: given, judged: given, rubric: await activeRubric(ctx), call: view.call, learnerNames: learnerNames(view.learner), now: ctx.now() })
  const repair = repairFor(spent, settings, asGiven.validation, given, gMap)
  const final = { ...saved.review, validation: { ...saved.review.validation, repairMessage: repair } }
  await ctx.write([put("packets", spent), ...saved.ops.filter((o) => !(o.op === "put" && o.store === "reviews")), put("reviews", final)])
  return { kind: "accepted", stage: packet.stage, report: final.validation, repair }
}

async function acceptStrategy(ctx: Ctx, view: CallView, packet: Packet, value: Record<string, unknown>, model: string | null): Promise<Submitted> {
  const { call, job, review, transcript, learner } = view
  const wait: Job | null = job && { ...moveJob(job, "validate", "ask_repair"), parts: [], updatedAt: ctx.now() }
  if (!review || !transcript) return { kind: "rejected", message: "The review this strategy is for is gone." }
  const { body, found } = readStrategyBody(value)
  if (!body) {
    // A strategy that fails never touches the review (§6.2).
    if (wait) await ctx.write([put("jobs", wait)])
    return { kind: "rejected", message: `The strategy couldn't be read. ${found.rejections.map((r) => r.detail).slice(0, 3).join(" ")} Your review is untouched. Ask Gemini to send the whole JSON again.` }
  }
  // A repair is about the words the first answer was given. Anything I corrected since is worked out afterwards, as always.
  const given = (packet.usedAt && view.plan && (await judgedRevision(ctx, view.plan, transcript, view.plan.transcriptRevision))) || transcript
  const { plan: content, report } = checkStrategy(body, { turns: given.turns, gMap: packet.gMap ?? {}, tokens: packet.tokens, contact: learner?.contactState ?? OPEN_CONTACT(ctx.now()), now: ctx.nowMs() })
  report.fixes.unshift(...found.fixes)
  report.rejections.unshift(...found.rejections)
  if (planIsEmpty(content) && report.rejections.length) {
    if (wait) await ctx.write([put("jobs", wait)])
    return { kind: "rejected", message: `Nothing in this strategy could be backed up by the transcript. Your review is untouched. ${report.rejections[0]?.detail ?? ""}` }
  }
  const validation = report.toReport(null)
  const repair = repairFor(packet, view.settings, validation, transcript, packet.gMap ?? {})
  const cited = citedLines(content)
  const plan: StrategistPlan = {
    id: ctx.id("plan"), callId: call.id, learnerId: call.learnerId, promptVersion: packet.promptVersion, ...content, packetId: packet.id, transcriptRevision: given.revision, validation: { ...validation, repairMessage: repair }, model,
    judged: Object.fromEntries(given.turns.filter((t) => cited.has(t.id)).map((t) => [t.id, fingerprint(t)])), ...ctx.stamp(),
  }
  const saved = await reviewOps(ctx, { call, review: { ...review, strategistPlanId: plan.id, versions: { ...review.versions, strategistPrompt: packet.promptVersion } }, transcript, plan, learner })
  await ctx.write([
    ...saved.ops, put("packets", { ...packet, usedAt: packet.usedAt ?? ctx.now(), updatedAt: ctx.now() }), ...(view.plan ? [del("plans", view.plan.id)] : []),
    ...(job ? [put("jobs", { ...(packet.usedAt ? job : moveJob(job, "validate", "accept")), partsDropAt: toIstIso(ctx.nowMs() + KEEP_TEXT_MS), lastError: null, updatedAt: ctx.now() })] : []),
  ])
  return { kind: "accepted", stage: "strategy", report: plan.validation, repair }
}

// ---------------------------------------------------------------- Undoing

/** One click: the answer that was just accepted belongs to another recording. The review before it, if any, comes back. */
export function wrongRecording(ctx: Ctx, callId: string): Promise<Result<{ restored: boolean }>> {
  return ctx.exclusive(async () => {
    const view = await callView(ctx, callId)
    if (!view?.review || !view.job) return fail("missing", "There is no review to undo.")
    const { call, review, job } = view
    const older = (await ctx.db.by<"reviews", Review>("reviews", "callId", callId)).filter((r) => r.status === "superseded").sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))[0]
    const transcript = older ? await ctx.db.get<Transcript>("transcripts", older.transcriptId) : null
    const gone: Op[] = [
      put("reviews", { ...review, status: "rejected", updatedAt: ctx.now() }), ...(await ctx.db.by<"findings", Finding>("findings", "reviewId", review.id)).map((f) => del("findings", f.id)), ...(view.plan ? [del("plans", view.plan.id)] : []),
      put("jobs", { ...job, state: older ? "done" : "queued", packetId: null, parts: [], updatedAt: ctx.now() }),
    ]
    if (older && transcript) {
      const back: Review = { ...older, status: older.validation.partial ? "partially_accepted" : "accepted", strategistPlanId: null }
      const saved = await reviewOps(ctx, { call: { ...call, latestReviewId: back.id, status: "reviewed" }, review: back, transcript, plan: null, learner: view.learner })
      await ctx.write([...gone, ...saved.ops])
      return ok({ restored: true })
    }
    await ctx.write([...gone, put("calls", { ...call, latestReviewId: null, latestTranscriptId: null, purpose: null, summary: null, status: moveCall(call.status, "wrong_recording"), updatedAt: ctx.now() }), ...(call.learnerId ? await projectionOps(ctx, call.learnerId, { without: [callId] }) : [])])
    return ok({ restored: false })
  })
}

// ---------------------------------------------------------------- My word against Gemini's (§9.5, §11.2)

type Change = { review: Review; correction: Correction; lesson: Parameters<typeof lessonOps>[2] }

/** Saves my decision, the correction it makes, and a drafted lesson for me to approve. */
async function decide(ctx: Ctx, callId: string, make: (view: CallView & { review: Review; transcript: Transcript }, hide: (text: string) => string) => Promise<Change | null>): Promise<Result<{ lesson: Lesson | null }>> {
  return ctx.exclusive(async () => {
    const view = await callView(ctx, callId)
    if (!view?.review || !view.transcript) return fail("missing", "There is no review here to change.")
    const change = await make({ ...view, review: view.review, transcript: view.transcript }, (text) => redact(text, hideFor(view.learner)).text)
    if (!change) return fail("missing", "That finding no longer exists.")
    const { ops, lesson } = await lessonOps(ctx, change.correction, change.lesson)
    const saved = await reviewOps(ctx, { call: view.call, review: change.review, transcript: view.transcript, plan: view.plan, learner: view.learner })
    await ctx.write([...saved.ops, put("corrections", change.correction), ...ops])
    return ok({ lesson })
  })
}

const correctionFor = (ctx: Ctx, review: Review, more: Pick<Correction, "target" | "before" | "after" | "reasonCode" | "note">): Correction => ({ id: ctx.id("correction"), callId: review.callId, reviewId: review.id, ...more, ...ctx.stamp() })
const shown = (r: Pick<MyRating, "rating" | "status">) => (r.status === "rated" ? String(r.rating) : r.status === "na" ? "not applicable" : "unknown")

export const overrideRating = (ctx: Ctx, callId: string, criterionId: string, mine: MyRating | null, reasonCode: CorrectionReason) =>
  decide(ctx, callId, async (view, hide) => {
    const rubric = await activeRubric(ctx)
    const rating = view.review.ratings.find((r) => r.criterionId === criterionId)
    if (!rating) return null
    const review = { ...view.review, ratings: view.review.ratings.map((r) => (r.criterionId === criterionId ? { ...r, myOverride: mine } : r)) }
    const quote = rating.evidence[0]?.quote
    const after = mine ?? { rating: rating.rating, status: rating.status, note: "" }
    return {
      review, correction: correctionFor(ctx, view.review, { target: { kind: "rating", id: criterionId }, before: rating.myOverride ?? { rating: rating.rating, status: rating.status }, after: mine, reasonCode: mine ? reasonCode : "other", note: mine?.note ?? "" }),
      lesson: {
        ...(quote ? { quote: hide(quote) } : {}), criterionName: criterionById(rubric, criterionId)?.name ?? criterionId, purpose: purposeOf(view.call, view.review), myRating: shown(after), geminiRating: shown(rating),
        scope: { criterionId, ...(reasonCode === "not_applicable" ? { purpose: purposeOf(view.call, view.review) } : {}) },
      },
    }
  })

const NOTE: Record<"confirmed" | "disputed" | "dismissed" | "reopen", string> = { confirmed: "You confirmed it.", disputed: "You disagree with it.", dismissed: "You set it aside.", reopen: "You reopened it." }

/** Every decision is dated and kept. Disagreeing never erases what was flagged (§9.4). */
export const decideFlag = (ctx: Ctx, callId: string, flagId: string, decision: "confirmed" | "disputed" | "dismissed" | "reopen", reasonCode: CorrectionReason = "other", note = "") =>
  decide(ctx, callId, async (view, hide) => {
    const rubric = await activeRubric(ctx)
    const flag = view.review.flags.find((f) => f.id === flagId)
    if (!flag) return null
    const state: FlagState = decision === "reopen" ? (flag.severity === "hard" ? "needs_source" : "candidate") : decision
    const label = rubric.integrity.flags[flag.code].label
    const real = reasonCode === "flag_wrong_deadline_was_real" ? " The deadline was real." : ""
    const myVerdict = decision === "confirmed" || decision === "disputed" ? decision : null
    const next: IntegrityFlag = {
      ...flag, state, myVerdict, decision: state === "candidate" ? null : decisionNow(flag, state, myVerdict, view.transcript.turns), myNote: note.trim() || flag.myNote,
      history: [...flag.history, { state, at: ctx.now(), reason: `${NOTE[decision]}${real}${note.trim() ? ` "${note.trim()}"` : ""}` }],
    }
    const quote = flag.evidence.find((e) => e.role === "counsellor")?.quote
    return {
      review: { ...view.review, flags: view.review.flags.map((f) => (f.id === flagId ? next : f)) },
      correction: correctionFor(ctx, view.review, { target: { kind: "flag", id: flagId }, before: flag.state, after: state, reasonCode: decision === "disputed" ? reasonCode : "other", note }),
      lesson: { ...(quote ? { quote: hide(quote) } : {}), flagLabel: label, scope: { flagCode: flag.code } },
    }
  })

export const judgeMoment = (ctx: Ctx, callId: string, momentId: string, verdict: "agree" | "disagree" | null, reasonCode: CorrectionReason = "other", note = "") =>
  decide(ctx, callId, async (view, hide) => {
    const moment = view.review.moments.find((m) => m.id === momentId)
    if (!moment) return null
    const quote = moment.response[0]?.quote
    return {
      review: { ...view.review, moments: view.review.moments.map((m) => (m.id === momentId ? { ...m, myVerdict: verdict } : m)) },
      correction: correctionFor(ctx, view.review, { target: { kind: "moment", id: momentId }, before: moment.myVerdict, after: verdict, reasonCode, note }),
      lesson: { ...(quote ? { quote: hide(quote) } : {}), geminiReading: moment.responseLabel.replaceAll("_", " "), scope: { technique: moment.technique } },
    }
  })

export const VERSIONS = { answerFormat: ANSWER_SCHEMA_VERSION, detectors: DETECTOR_VERSION, prompts: PROMPT_FOR }

// ---------------------------------------------------------------- Housekeeping

/** §4.5, §6.7: message texts and pasted answers are kept for 7 days, then dropped. Hashes and IDs stay. */
export async function purgeExpired(ctx: Ctx): Promise<number> {
  const now = ctx.nowMs()
  const packets = (await ctx.db.all<Packet>("packets")).filter((p) => p.text && Date.parse(p.textDropsAt) <= now)
  const jobs = (await ctx.db.all<Job>("jobs")).filter((j) => j.parts.length && j.partsDropAt && Date.parse(j.partsDropAt) <= now)
  if (packets.length || jobs.length) await ctx.write([...packets.map((p) => put("packets", { ...p, text: null, tokens: [] })), ...jobs.map((j) => put("jobs", { ...j, parts: [], partsDropAt: null }))])
  return packets.length + jobs.length
}
