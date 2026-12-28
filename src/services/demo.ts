/** Fills the demo with fictional calls, through the same steps a real call takes. */
import { put } from "../infra/db"
import type { ExchangeStage, Learner, Packet } from "../domain/types"
import { confirmSpeakers, newCallOps } from "./calls"
import type { Ctx } from "./context"
import { newLearner, setContactState } from "./learners"
import { markCopied, preparePacket, submitAnswer } from "./review"
import { SHIPPED } from "./rubrics"
import { sampleAnswer, SAMPLES, transcriptOf, type Sample } from "./samples"
import { STEP } from "../domain/packet/build"
import { quoteInText } from "../domain/validate/quotes"

const criterionIds = SHIPPED.criteria.map((c) => c.id)
/** The demo call waiting for a review, so the exchange can be tried without a real recording. */
export const WAITING = SAMPLES.F07

/** Which sample a demo call is. Stored as the "file name", which the demo shows as SAMPLE. */
const fileNameOf = (s: Sample) => `SAMPLE ${s.id} ${s.title}`
export const sampleFor = (fileName: string | null): Sample | null => Object.values(SAMPLES).find((s) => fileNameOf(s) === fileName) ?? null

export async function seedDemo(ctx: Ctx): Promise<void> {
  const learners = new Map<string, Learner>()
  const add = async (s: Sample, options: { review: boolean; strategy?: boolean; confirm?: boolean }) => {
    const learner = learners.get(s.call.alias) ?? (await newLearner(ctx, { alias: s.call.alias, displayName: null }))
    learners.set(s.call.alias, learner)
    const { call, ops } = newCallOps(ctx, {
      learnerId: learner.id, startedAt: s.call.startedAt, durationSec: s.call.durationSec, keepAudio: false, source: { type: "upload", fileName: fileNameOf(s), fileHash: null, sizeBytes: null, mime: null },
    })
    await ctx.write([put("learners", learner), ...ops])
    if (options.review) await play(ctx, call.id, "review", s)
    if (options.confirm !== false && options.review) await confirmSpeakers(ctx, call.id)
    if (options.strategy) await play(ctx, call.id, "strategy", s)
    return { callId: call.id, learner }
  }
  await add(SAMPLES.F02, { review: true })
  await add(SAMPLES.F03, { review: true })
  const optedOut = await add(SAMPLES.F08, { review: true })
  await setContactState(ctx, optedOut.learner.id, { state: "opt_out", channel: null, source: { callId: optedOut.callId, turnId: "t004" }, resumeAt: null, since: SAMPLES.F08.call.startedAt })
  await play(ctx, optedOut.callId, "strategy", SAMPLES.F08)
  await add(SAMPLES.F01, { review: true, strategy: true })
  await add(SAMPLES.F10a, { review: true })
  await add(SAMPLES.F10b, { review: true, strategy: true })
  await add(SAMPLES.F11, { review: true, strategy: true })
  await add(SAMPLES.F14, { review: true })
  await add(WAITING, { review: false })
}

async function play(ctx: Ctx, callId: string, stage: ExchangeStage, s: Sample): Promise<void> {
  const packet = await preparePacket(ctx, callId, stage)
  if (!packet.ok) throw new Error(packet.message)
  await markCopied(ctx, packet.value.id, "packet_copied")
  const answer = await submitAnswer(ctx, callId, demoAnswer(packet.value, s))
  if (!answer.ok) throw new Error(answer.message)
  if (answer.value.kind !== "accepted") throw new Error(`Sample ${s.id} wasn't accepted: ${JSON.stringify(answer.value)}`)
}

/** What Gemini would say about a sample call. */
export const demoAnswer = (p: Packet, s: Sample) =>
  sampleAnswer(s, { packetId: p.id, callId: p.callId, step: STEP[p.stage], sourceRevision: p.sourceRevision, promptVersion: p.promptVersion, rubricVersion: p.rubricVersion }, criterionIds)

/**
 * §2.3: real data can never be imported into Demo. There is no file picker there, and this closes the other door: a pasted
 * transcript has to be the sample's own words.
 */
export function isSampleTranscript(value: unknown, s: Sample): boolean {
  const turns = (value as { transcript?: { turns?: { text?: unknown }[] }; turns?: { text?: unknown }[] } | null)
  const given = turns?.transcript?.turns ?? turns?.turns
  if (given === undefined) return true
  const own = transcriptOf(s).turns.map((t) => t.text)
  return Array.isArray(given) && given.every((t) => typeof t.text === "string" && own.some((o) => quoteInText(t.text as string, o)))
}
