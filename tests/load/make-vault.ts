/** 500 fictional calls in one encrypted backup, made by the real services, for tools/load.mjs to restore in a real browser. */
import "fake-indexeddb/auto"
import { writeFileSync } from "node:fs"
import { deepCopy } from "../unit/helpers"
import { answerTo, good, opened, recording } from "../unit/session"
import { exportBackup } from "../../src/services/backup"
import { importRecording } from "../../src/services/calls"
import { markCopied, preparePacket, submitAnswer } from "../../src/services/review"
import { SAMPLES, type Sample } from "../../src/services/samples"

const CALLS = 500
const { vault, ctx } = await opened()
const kinds = [SAMPLES.F02, SAMPLES.F14, SAMPLES.F01, SAMPLES.F03, SAMPLES.F07, SAMPLES.F10a]
const clock = (n: number) => `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`
const filler = ["Haan sir, ye samajh aa gaya mujhe.", "Theek hai, aur kuch poochna hai aapko?", "Nahi, abhi ke liye itna hi, baaki baad mein dekhenge.", "Main note kar leta hoon taaki aapko dobara na batana pade."]

/** A real 10-minute call has about 130 lines, so a third of these do too. */
function lengthened(s: Sample): Sample {
  let at = s.call.durationSec
  while (s.turns.length < 130) {
    s.turns.push([s.turns.length % 2 ? "L" : "C", clock(at), clock(at + 3), filler[s.turns.length % 4] ?? ""])
    at += 4
  }
  s.call.durationSec = at
  return s
}

const learners: string[] = []
for (let i = 0; i < CALLS; i++) {
  const copy = deepCopy(kinds[i % kinds.length] ?? SAMPLES.F02)
  const s = i % 6 < 2 ? lengthened(copy) : copy
  const file = { ...recording(s, `load-${i}.mp3`), waveform: Array.from({ length: 1000 }, (_, k) => Math.round(1000 * Math.abs(Math.sin(k * (i + 1)))) / 1000) }
  // Three calls each, spread out the way calls to one person really are.
  const known = i % 3 ? learners[(i * 7919) % learners.length] : undefined
  const { callId, linked } = good(await importRecording(ctx, file, { startedAt: s.call.startedAt, ...(known ? { learnerId: known } : { addLearner: true }) }))
  if (!known && linked) learners.push(linked.id)
  const packet = good(await preparePacket(ctx, callId, "review"))
  good(await markCopied(ctx, packet.id, "packet_copied"))
  const result = good(await submitAnswer(ctx, callId, answerTo(packet, s)))
  if (result.kind !== "accepted") throw new Error(`Call ${i} wasn't accepted`)
}
const { blob } = good(await exportBackup(vault, ctx))
writeFileSync(".cache/load.relay", new Uint8Array(await blob.arrayBuffer()))
