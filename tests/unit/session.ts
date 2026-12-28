import "fake-indexeddb/auto"
import { beforeEach } from "node:test"
import assert from "node:assert/strict"
import { browser } from "./fake-platform"
import { criterionIds, sample } from "./pipeline"
import { DB_NAME, Vault } from "../../src/services/vault"
import { callView, importRecording, type NewRecording } from "../../src/services/calls"
import { markCopied, preparePacket, submitAnswer, type Submitted } from "../../src/services/review"
import type { Ctx } from "../../src/services/context"
import { sampleAnswer, type Sample } from "../../src/services/samples"
import { deleteDatabase, rawRows, type Row, type StoreName } from "../../src/infra/db"
import type { ExchangeStage, Packet } from "../../src/domain/types"

export const PASS = "correct horse battery staple"

export const good = <T>(r: { ok: true; value: T } | { ok: false; message: string; detail: string }): T => {
  assert(r.ok, r.ok ? "" : `${r.message} ${r.detail}`)
  return r.value
}
export async function opened(b = browser()) {
  const vault = new Vault(b.tab())
  await vault.start()
  if (vault.state.status === "absent") good(await vault.create(PASS, { browserProfile: "Relay" }))
  else good(await vault.unlock(PASS))
  assert(vault.state.status === "open")
  return { vault, ctx: vault.state.ctx, b }
}
export const ctxOf = (v: Vault): Ctx => {
  assert(v.state.status === "open")
  return v.state.ctx
}
let n = 0
export const recording = (s: Sample, fileName = `call-${++n}.mp3`): NewRecording => ({ fileName, mime: "audio/mpeg", bytes: new TextEncoder().encode(`${s.id} ${++n}`).buffer, durationSec: s.call.durationSec, waveform: [0, 1, 0.5] })
export const add = async (ctx: Ctx, s: Sample, options: { fileName?: string; learnerId?: string | null } = {}) =>
  good(await importRecording(ctx, recording(s, options.fileName), { startedAt: s.call.startedAt, ...(options.learnerId ? { learnerId: options.learnerId } : {}) })).callId

export const answerTo = (p: Packet, s: Sample) => sampleAnswer(s, {
  packetId: p.id, callId: p.callId, step: { transcribe: "transcribe", review: "review_with_transcript", review_text: "review", strategy: "strategist" }[p.stage], sourceRevision: p.sourceRevision, promptVersion: p.promptVersion, rubricVersion: p.rubricVersion,
}, criterionIds)
/** Copy the message, let "Gemini" answer, paste. */
export async function exchange(ctx: Ctx, callId: string, s: Sample, stage: ExchangeStage = "review"): Promise<Submitted> {
  const p = good(await preparePacket(ctx, callId, stage))
  good(await markCopied(ctx, p.id, "packet_copied"))
  return good(await submitAnswer(ctx, callId, answerTo(p, s)))
}
export async function reviewed(ctx: Ctx, id: string, options: { learnerId?: string } = {}) {
  const s = sample(id)
  const callId = await add(ctx, s, options)
  assert.equal((await exchange(ctx, callId, s)).kind, "accepted")
  return callId
}
export const view = async (ctx: Ctx, callId: string) => {
  const v = await callView(ctx, callId)
  assert(v)
  return v
}
export const rows = async (vault: Vault) => {
  const out: { store: StoreName; row: Row }[] = []
  for await (const r of rawRows(vault.raw()!.idb)) out.push(r)
  return out
}


/** Every test starts with no vault at all. */
export const freshBrowser = () => beforeEach(async () => {
  await deleteDatabase(DB_NAME.real)
  await deleteDatabase(DB_NAME.demo)
})

