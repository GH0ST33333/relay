/** Importing a recording, and every correction I can make to a transcript. */
import { readFileName } from "../domain/filename"
import { recompute, fingerprint, findingsFor, summarise } from "../domain/review"
import { fail, ok, type Result } from "../domain/result"
import { nextCallStatus, type CallEvent } from "../domain/state"
import type { Strategy } from "../domain/strategy"
import { decisionNow } from "../domain/validate/review"
import type {
  AudioManifest, Batch, Call, CallPurpose, CallStatus, Correction, Finding, IntegrityFlag, Job, Learner, Packet, Review, Settings, Speaker, StrategistPlan, Transcript, Turn, TurnCheck, Waveform,
} from "../domain/types"
import { AUDIO_CHUNK_BYTES, sha256Hex } from "../infra/crypto"
import { del, put, type Op } from "../infra/db"
import type { Ctx } from "./context"
import { evidenceOfCall, getLearner, learnersByPhone, newLearner, projectionOps, strategyNow } from "./learners"
import { judgedRevision } from "./revisions"
import { activeRubric } from "./rubrics"
import { loadSettings, missingConsents, REVIEW_RULES, saveSettings } from "./settings"

export const listCalls = async (ctx: Ctx): Promise<Call[]> => (await ctx.db.all<Call>("calls")).sort((a, b) => Date.parse(b.startedAt ?? b.createdAt) - Date.parse(a.startedAt ?? a.createdAt))

export type NewRecording = {
  fileName: string
  mime: string
  bytes: ArrayBuffer
  durationSec: number | null
  waveform: number[] | null
}
export type ImportOptions = { startedAt?: string | null; /** Whose call this is, if I said. Otherwise the number in the file name decides. */ learnerId?: string | null; /** I said this is somebody new. */ addLearner?: boolean; keepAudio?: boolean }
export type Imported = { callId: string; linked: Learner | null; /** More than one learner has this number, so I choose. */ choices: Learner[]; phone: string | null }

/** Everything about one import is saved together or not at all (§3.4). */
export async function importRecording(ctx: Ctx, file: NewRecording, options: ImportOptions = {}): Promise<Result<Imported>> {
  if (ctx.mode === "demo") return fail("demo", "The demo can't take real recordings. Unlock your own vault to import one.")
  const settings = await loadSettings(ctx)
  if (missingConsents(settings).length) return fail("consent", "Tick the consent statements in Settings before importing a recording.")
  if (!file.bytes.byteLength) return fail("empty", "That file is empty. Nothing was imported.")
  return ctx.exclusive(async () => {
    const fileHash = await sha256Hex(file.bytes)
    const twin = (await ctx.db.all<Call>("calls")).find((c) => c.source.fileHash === fileHash)
    if (twin) return fail("duplicate", "This recording is already in Relay. Nothing was imported.", twin.id)
    const hints = readFileName(file.fileName)
    const matches = options.learnerId || options.addLearner || !hints.phone ? [] : await learnersByPhone(ctx, hints.phone)
    const added = options.addLearner ? await newLearner(ctx, { phone: hints.phone }) : null
    const linked = added ?? (options.learnerId ? await getLearner(ctx, options.learnerId) : matches.length === 1 ? matches[0] ?? null : null)
    const ops = newCallOps(ctx, {
      learnerId: linked?.id ?? null, startedAt: options.startedAt ?? hints.startedAt, durationSec: file.durationSec, keepAudio: options.keepAudio ?? false,
      source: { type: "upload", fileName: file.fileName, fileHash, sizeBytes: file.bytes.byteLength, mime: file.mime || null },
    })
    if (file.waveform && file.durationSec) ops.ops.push(put("waveforms", { id: ctx.id("waveform"), callId: ops.call.id, points: file.waveform, durationSec: file.durationSec, ...ctx.stamp() } satisfies Waveform))
    await ctx.write([...(added ? [put("learners", added)] : []), ...ops.ops])
    if (options.keepAudio) await keepAudio(ctx, ops.call.id, file)
    return ok({ callId: ops.call.id, linked, choices: matches.length > 1 ? matches : [], phone: hints.phone })
  })
}

/** A call always arrives in a batch, even alone, so sixty at once later works the same way. */
export function newCallOps(ctx: Ctx, details: Pick<Call, "learnerId" | "startedAt" | "durationSec" | "source" | "keepAudio">): { call: Call; job: Job; ops: Op[] } {
  const call: Call = {
    id: ctx.id("call"), kind: "call", direction: "unknown", purpose: null, purposeOverride: null, status: "awaiting_review", latestReviewId: null, starred: false, myReflection: null, excludeFromStats: false, tags: [],
    latestTranscriptId: null, summary: null, ...details, ...ctx.stamp(),
  }
  const batchId = ctx.id("batch")
  const job: Job = { id: ctx.id("job"), batchId, callId: call.id, state: "queued", pausedFrom: null, attempts: 0, lastError: null, packetId: null, parts: [], partsDropAt: null, ...ctx.stamp() }
  const batch: Batch = { id: batchId, route: "gemini_app", jobIds: [job.id], state: "open", estCostInr: null, ...ctx.stamp() }
  return { call, job, ops: [put("calls", call), put("jobs", job), put("batches", batch)] }
}

async function keepAudio(ctx: Ctx, callId: string, file: NewRecording): Promise<void> {
  const manifest: AudioManifest = { id: ctx.id("audio"), callId, mime: file.mime || "audio/mpeg", sizeBytes: file.bytes.byteLength, chunks: Math.ceil(file.bytes.byteLength / AUDIO_CHUNK_BYTES), ...ctx.stamp() }
  await ctx.db.putAudio(manifest, new Uint8Array(file.bytes))
}

/** The kept recording, decrypted. Asked for only when I press play (§2.2). */
export async function storedAudio(ctx: Ctx, callId: string): Promise<Blob | null> {
  const [manifest] = await ctx.db.by<"audio", AudioManifest>("audio", "callId", callId)
  return manifest ? ctx.db.getAudio(manifest) : null
}

/** For listening without storing: the file must be the same one, byte for byte (§5.6). */
export async function matchesRecording(ctx: Ctx, callId: string, bytes: ArrayBuffer): Promise<boolean> {
  const call = await ctx.db.get<Call>("calls", callId)
  return call?.source.fileHash === (await sha256Hex(bytes))
}

// ---------------------------------------------------------------- Reading one call

export type CallView = {
  call: Call
  learner: Learner | null
  transcript: Transcript | null
  review: Review | null
  /** The strategy as saved, only for writing it back. Show `strategy`. */
  plan: StrategistPlan | null
  strategy: Strategy | null
  checks: TurnCheck[]
  job: Job | null
  packet: Packet | null
  waveform: Waveform | null
  settings: Settings
}

export async function callView(ctx: Ctx, callId: string): Promise<CallView | null> {
  const call = await ctx.db.get<Call>("calls", callId)
  if (!call) return null
  const [learner, transcript, evidence, checks, [job], [waveform], settings] = await Promise.all([
    getLearner(ctx, call.learnerId), call.latestTranscriptId ? ctx.db.get<Transcript>("transcripts", call.latestTranscriptId) : null, evidenceOfCall(ctx, call), ctx.db.by<"checks", TurnCheck>("checks", "callId", callId),
    ctx.db.by<"jobs", Job>("jobs", "callId", callId), ctx.db.by<"waveforms", Waveform>("waveforms", "callId", callId), loadSettings(ctx),
  ])
  return { call, learner, transcript, review: evidence?.review ?? null, plan: evidence?.plan ?? null, strategy: evidence?.strategy ?? null, checks, job: job ?? null, packet: job?.packetId ? await ctx.db.get<Packet>("packets", job.packetId) : null, waveform: waveform ?? null, settings }
}

export const learnerNames = (learner: Learner | null) => (learner ? [learner.displayName ?? "", ...learner.hidden.filter((h) => h.as === "LEARNER").map((h) => h.text)].filter(Boolean) : [])

// ---------------------------------------------------------------- Saving a changed review with everything it affects

/** A call whose review a correction outdated is marked so, until the correction is undone or Gemini judges the call again (§5.15). */
const drift = (status: CallStatus, stale: boolean): CallEvent | undefined => (stale ? (status === "reviewed" ? "edit_transcript" : undefined) : status === "stale" ? "undo_edit" : undefined)

/**
 * Re-checks a review after something changed, and returns the writes for the review, its rows, its plan, its call and its
 * learner. One list, one transaction.
 */
export async function reviewOps(ctx: Ctx, input: { call: Call; review: Review; transcript: Transcript; plan: StrategistPlan | null; learner: Learner | null; event?: CallEvent }): Promise<{ ops: Op[]; call: Call; review: Review; strategy: Strategy | null }> {
  const { learner, transcript } = input
  const review = recompute(input.review, { transcript, judged: await judgedRevision(ctx, input.review, transcript), rubric: await activeRubric(ctx), call: input.call, learnerNames: learnerNames(learner), now: ctx.now() })
  const plan = input.plan && { ...input.plan, learnerId: input.call.learnerId, updatedAt: ctx.now() }
  const strategy = await strategyNow(ctx, plan, transcript)
  const event = input.event ?? drift(input.call.status, review.stale)
  const status = event ? nextCallStatus(input.call.status, event) : null
  const call: Call = { ...input.call, purpose: review.purpose, latestTranscriptId: transcript.id, summary: summarise(review, strategy !== null && !strategy.withdrawn), status: status?.ok ? status.value : input.call.status, updatedAt: ctx.now() }
  const old = await ctx.db.by<"findings", Finding>("findings", "reviewId", review.id)
  const rows = findingsFor(review, call.learnerId)
  const keep = new Set(rows.map((r) => r.id))
  const ops: Op[] = [
    put("reviews", review), put("calls", call), ...(plan ? [put("plans", plan)] : []), ...rows.map((r) => put("findings", r)), ...old.filter((r) => !keep.has(r.id)).map((r) => del("findings", r.id)),
    ...(call.learnerId ? await projectionOps(ctx, call.learnerId, { replace: [{ call, review, transcript, strategy }] }) : []),
  ]
  return { ops, call, review, strategy }
}

type Bundle = { call: Call; learner: Learner | null; transcript: Transcript; review: Review | null; plan: StrategistPlan | null; strategy: Strategy | null }

async function bundle(ctx: Ctx, callId: string): Promise<Bundle | null> {
  const v = await callView(ctx, callId)
  return v?.transcript ? { call: v.call, learner: v.learner, transcript: v.transcript, review: v.review, plan: v.plan, strategy: v.strategy } : null
}

const correction = (ctx: Ctx, callId: string, reviewId: string | null, more: Pick<Correction, "target" | "before" | "after" | "reasonCode"> & { note?: string }): Correction => ({ id: ctx.id("correction"), callId, reviewId, note: "", ...more, ...ctx.stamp() })

// ---------------------------------------------------------------- Transcript corrections (§5.3, §7.5)

export type TurnEdit = { text?: string; speaker?: Speaker; otherLabel?: string | null }
/** What a correction did: nothing, put a quote in new words, took something that rested on the line, or brought it back. */
export type Effect = "untouched" | "stands" | "trimmed" | "restored"
export type Edited = { review: Effect; strategy: Effect | "withdrawn" }

function effectOnReview(turn: Turn, before: Review, after: Review): Effect {
  const [had, has] = [before.outdated ?? [], after.outdated]
  if (has.some((id) => !had.includes(id))) return "trimmed"
  if (has.length < had.length) return "restored"
  return turn.id in after.judged && after.judged[turn.id] !== fingerprint(turn) && !has.includes(turn.id) ? "stands" : "untouched"
}

const effectOnStrategy = (turnId: string, before: Strategy | null, after: Strategy | null): Edited["strategy"] => {
  if (!before || !after || (after.withdrawn && before.withdrawn)) return "untouched"
  if (after.withdrawn) return "withdrawn"
  if (before.withdrawn || after.setAside.length < before.setAside.length) return "restored"
  return after.setAside.length > before.setAside.length ? "trimmed" : after.fixes.some((f) => f.turnId === turnId) ? "stands" : "untouched"
}

/** Saves a new revision. The old one is kept, so nothing Gemini said is ever overwritten. */
export function editTurn(ctx: Ctx, callId: string, turnId: string, change: TurnEdit, how: TurnCheck["how"] = "without_audio"): Promise<Result<Edited>> {
  return ctx.exclusive(async () => {
    const b = await bundle(ctx, callId)
    const before = b?.transcript.turns.find((t) => t.id === turnId)
    if (!b || !before) return fail("missing", "That line no longer exists.")
    const text = change.text?.normalize("NFC").trim()
    if (text === "") return fail("empty", "A line can't be empty. Nothing was changed.")
    const speaker = change.speaker ?? before.speaker
    const after: Turn = {
      ...before, text: text ?? before.text, speaker, speakerConfidence: change.speaker ? "high" : before.speakerConfidence, otherLabel: speaker === "other" ? change.otherLabel ?? before.otherLabel : null,
      unclear: /\[unclear/i.test(text ?? before.text), overlap: /\[overlap/i.test(text ?? before.text),
    }
    if (after.text === before.text && after.speaker === before.speaker && after.otherLabel === before.otherLabel) return ok({ review: "untouched" as const, strategy: "untouched" as const })

    const turns = b.transcript.turns.map((t) => (t.id === turnId ? after : t))
    const transcript: Transcript = { ...b.transcript, id: ctx.id("transcript"), revision: b.transcript.revision + 1, origin: "manual_edit", turns, unclearCount: turns.filter((t) => t.unclear).length, ...ctx.stamp() }
    const ops: Op[] = [put("transcripts", transcript)]
    if (after.text !== before.text) ops.push(put("corrections", correction(ctx, callId, b.review?.id ?? null, { target: { kind: "turn_text", id: turnId }, before: before.text, after: after.text, reasonCode: "mistranscribed" })))
    if (after.speaker !== before.speaker) ops.push(put("corrections", correction(ctx, callId, b.review?.id ?? null, { target: { kind: "speaker", id: turnId }, before: before.speaker, after: after.speaker, reasonCode: "wrong_speaker", note: after.text })))
    ops.push(put("checks", checkRecord(ctx, callId, after, after.text !== before.text ? "fixed" : after.speaker === "other" ? "other_speaker" : "swapped", how)))

    if (!b.review) {
      await ctx.write([...ops, put("calls", { ...b.call, latestTranscriptId: transcript.id, updatedAt: ctx.now() })])
      return ok({ review: "untouched" as const, strategy: "untouched" as const })
    }
    const saved = await reviewOps(ctx, { ...b, transcript, review: b.review })
    await ctx.write([...ops, ...saved.ops])
    return ok({ review: effectOnReview(after, b.review, saved.review), strategy: effectOnStrategy(turnId, b.strategy, saved.strategy) })
  })
}

const checkRecord = (ctx: Ctx, callId: string, turn: Turn, result: TurnCheck["result"], how: TurnCheck["how"]): TurnCheck => ({ id: ctx.id("check"), callId, turnId: turn.id, fingerprint: fingerprint(turn), result, how, ...ctx.stamp() })

/**
 * "I listened, and the words are right." For a possible hard flag that settles what was said, not whether it was a breach,
 * so the flag moves on to needing my decision (§9.4).
 */
export function recordCheck(ctx: Ctx, callId: string, turnId: string, result: "confirmed" | "unclear", how: TurnCheck["how"]): Promise<Result<null>> {
  return ctx.exclusive(async () => {
    const b = await bundle(ctx, callId)
    const turn = b?.transcript.turns.find((t) => t.id === turnId)
    if (!b || !turn) return fail("missing", "That line no longer exists.")
    const ops: Op[] = [put("checks", checkRecord(ctx, callId, turn, result, how))]
    if (b.review && result === "confirmed") {
      const heard = how === "audio" ? "You listened and the words are right. Was the claim true?" : "You confirmed the words without the recording. Was the claim true?"
      const flags = b.review.flags.map((f): IntegrityFlag =>
        f.state === "needs_audio_check" && f.evidence.some((e) => e.turnId === turnId) ? { ...f, state: "needs_source", decision: decisionNow(f, "needs_source", null, b.transcript.turns), history: [...f.history, { state: "needs_source", at: ctx.now(), reason: heard }] } : f)
      ops.push(...(await reviewOps(ctx, { ...b, review: { ...b.review, flags } })).ops)
    }
    await ctx.write(ops)
    return ok(null)
  })
}

/** "These speakers are right." Not a new revision: no word and no label changes. */
export function confirmSpeakers(ctx: Ctx, callId: string): Promise<Result<null>> {
  return ctx.exclusive(async () => {
    const b = await bundle(ctx, callId)
    if (!b) return fail("missing", "There is no transcript to confirm.")
    const transcript: Transcript = { ...b.transcript, speakerConfirmed: true, updatedAt: ctx.now() }
    if (b.review) {
      const event = b.call.status === "needs_speaker_check" ? { event: "confirm_speakers" as const } : {}
      await ctx.write([put("transcripts", transcript), ...(await reviewOps(ctx, { ...b, transcript, review: b.review, ...event })).ops])
      return ok(null)
    }
    // Transcribe first: the transcript is ready and the review is the next message.
    const status = nextCallStatus(b.call.status, "transcript_ready")
    await ctx.write([put("transcripts", transcript), put("calls", { ...b.call, status: status.ok ? status.value : b.call.status, updatedAt: ctx.now() })])
    return ok(null)
  })
}

/** Exchanges "you" and "learner" everywhere, for when Gemini has the two the wrong way round. */
export async function swapAllSpeakers(ctx: Ctx, callId: string): Promise<Result<null>> {
  return ctx.exclusive(async () => {
    const b = await bundle(ctx, callId)
    if (!b) return fail("missing", "There is no transcript to change.")
    const swap: Partial<Record<Speaker, Speaker>> = { counsellor: "learner", learner: "counsellor" }
    const transcript: Transcript = { ...b.transcript, id: ctx.id("transcript"), revision: b.transcript.revision + 1, origin: "manual_edit", turns: b.transcript.turns.map((t) => ({ ...t, speaker: swap[t.speaker] ?? t.speaker })), ...ctx.stamp() }
    if (!b.review) await ctx.write([put("transcripts", transcript), put("calls", { ...b.call, latestTranscriptId: transcript.id, updatedAt: ctx.now() })])
    else await ctx.write([put("transcripts", transcript), ...(await reviewOps(ctx, { ...b, transcript, review: b.review })).ops])
    return ok(null)
  })
}

/**
 * Once after an update: reviews that an earlier version cut back for a small fix are worked out again by today's rules.
 * Returns how many are whole again.
 */
export async function bringUpToDate(ctx: Ctx): Promise<number> {
  if ((await loadSettings(ctx)).reviewRules >= REVIEW_RULES) return 0
  let whole = 0
  for (const { id, latestReviewId } of await ctx.db.all<Call>("calls")) {
    if (!latestReviewId || !(await ctx.db.get<Review>("reviews", latestReviewId))?.stale) continue
    await ctx.exclusive(async () => {
      const call = await ctx.db.get<Call>("calls", id)
      const evidence = call && (await evidenceOfCall(ctx, call))
      if (!evidence) return
      const saved = await reviewOps(ctx, { ...evidence, learner: await getLearner(ctx, call.learnerId) })
      await ctx.write(saved.ops)
      if (!saved.review.stale) whole++
    })
  }
  await saveSettings(ctx, { reviewRules: REVIEW_RULES })
  return whole
}

// ---------------------------------------------------------------- The call itself

export function linkLearner(ctx: Ctx, callId: string, learner: Learner, isNew = false): Promise<Result<null>> {
  return ctx.exclusive(async () => {
    const call = await ctx.db.get<Call>("calls", callId)
    if (!call) return fail("missing", "That call no longer exists.")
    const before = call.learnerId
    const next: Call = { ...call, learnerId: learner.id, updatedAt: ctx.now() }
    const evidence = await evidenceOfCall(ctx, next)
    const saved = evidence ? await reviewOps(ctx, { ...evidence, call: next, learner }) : { ops: [put("calls", next)] }
    await ctx.write([...(isNew ? [put("learners", learner)] : []), ...saved.ops, ...(before && before !== learner.id ? await projectionOps(ctx, before, { without: [callId] }) : [])])
    return ok(null)
  })
}

export function setPurpose(ctx: Ctx, callId: string, purpose: CallPurpose | null): Promise<Result<null>> {
  return ctx.exclusive(async () => {
    const v = await callView(ctx, callId)
    if (!v) return fail("missing", "That call no longer exists.")
    const call = { ...v.call, purposeOverride: purpose }
    await ctx.write(v.review && v.transcript ? (await reviewOps(ctx, { call, review: v.review, transcript: v.transcript, plan: v.plan, learner: v.learner })).ops : [put("calls", { ...call, updatedAt: ctx.now() })])
    return ok(null)
  })
}

export function updateCall(ctx: Ctx, callId: string, change: Partial<Pick<Call, "starred" | "excludeFromStats" | "startedAt">>): Promise<Result<null>> {
  return ctx.exclusive(async () => {
    const call = await ctx.db.get<Call>("calls", callId)
    if (!call) return fail("missing", "That call no longer exists.")
    const next = { ...call, ...change, updatedAt: ctx.now() }
    // A different date changes when "kal" was, so the promises are worked out again.
    const evidence = change.startedAt !== undefined ? await evidenceOfCall(ctx, next) : null
    await ctx.write(evidence ? (await reviewOps(ctx, { ...evidence, call: next, learner: await getLearner(ctx, next.learnerId) })).ops : [put("calls", next)])
    return ok(null)
  })
}
