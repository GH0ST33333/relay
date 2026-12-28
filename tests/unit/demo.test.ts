import { describe, test } from "node:test"
import assert from "node:assert/strict"
import { deepCopy } from "./helpers"
import { browser } from "./fake-platform"
import { add, ctxOf, freshBrowser, good, opened, view } from "./session"
import { peaks } from "../../src/infra/waveform"
import { listCalls } from "../../src/services/calls"
import { demoAnswer, seedDemo, WAITING } from "../../src/services/demo"
import { learnerView, listLearners } from "../../src/services/learners"
import { markCopied, preparePacket, submitAnswer } from "../../src/services/review"
import { SAMPLES } from "../../src/services/samples"
import { Vault } from "../../src/services/vault"

freshBrowser()

async function demo(origin?: string) {
  const vault = new Vault(browser(origin).tab())
  await vault.start()
  good(await vault.openDemo(seedDemo))
  return ctxOf(vault)
}

describe("demo (§2.3)", () => {
  test("opens anywhere, with every sample accepted by the real checks", async () => {
    const ctx = await demo("https://someone.github.io")
    const calls = await listCalls(ctx)
    assert.equal(calls.length, 9)
    assert.equal(calls.filter((c) => c.latestReviewId).length, 8)
    assert(calls.every((c) => c.source.fileName?.startsWith("SAMPLE ")))
    const blocked = (await listLearners(ctx)).find((l) => l.contactState.state === "opt_out")
    assert((await learnerView(ctx, blocked?.id ?? ""))?.brief.blocked)
  })
  test("takes an answer about its own sample, refuses anything else", async () => {
    const ctx = await demo()
    const waiting = (await listCalls(ctx)).find((c) => !c.latestReviewId)
    assert(waiting)
    const p = good(await preparePacket(ctx, waiting.id, "review"))
    good(await markCopied(ctx, p.id, "packet_copied"))
    const real = deepCopy(WAITING)
    real.turns[7] = ["L", "01:15", "01:24", "Sir, ye ek asli learner ki baat hai."]
    const r = good(await submitAnswer(ctx, waiting.id, demoAnswer(p, real)))
    assert.match(r.kind === "rejected" ? r.message : "", /only takes answers about its own sample calls/)
    assert.equal((await view(ctx, waiting.id)).review, null)
    assert.equal(good(await submitAnswer(ctx, waiting.id, demoAnswer(p, WAITING))).kind, "accepted")
  })
  test("a real vault has no such limit", async () => {
    const { ctx } = await opened()
    const id = await add(ctx, SAMPLES.F01)
    const p = good(await preparePacket(ctx, id, "review"))
    good(await markCopied(ctx, p.id, "packet_copied"))
    assert.equal(good(await submitAnswer(ctx, id, demoAnswer(p, SAMPLES.F01))).kind, "accepted")
  })
})

test("waveform: 1,000 peaks at most, scaled to the loudest", () => {
  assert.deepEqual(peaks(Float32Array.from([0, 0.5, -0.25, 0.1]), 2), [1, 0.5])
  assert.equal(peaks(new Float32Array(480_000), 1000).length, 1000)
  assert.deepEqual(peaks(new Float32Array(3), 1000), [0, 0, 0])
})
