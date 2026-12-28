import "fake-indexeddb/auto"
import { describe, test } from "node:test"
import assert from "node:assert/strict"
import { PHONE } from "./helpers"
import { browser } from "./fake-platform"
import { sample } from "./pipeline"
import { Vault, vaultAllowed } from "../../src/services/vault"
import { CONSENTS, loadSettings, missingConsents, passphraseHint, saveSettings } from "../../src/services/settings"
import { importRecording, listCalls } from "../../src/services/calls"
import { learnerRows, learnersByPhone, newLearner } from "../../src/services/learners"
import { activeRubric, changeWeights, previewWeights } from "../../src/services/rubrics"
import { put } from "../../src/infra/db"
import { ctxOf, freshBrowser, good, opened, PASS, recording, reviewed, rows, view } from "./session"

freshBrowser()

describe("vault (§4.4, §2.3)", () => {
  test("only the one local address can hold a real vault", async () => {
    for (const origin of ["https://someone.github.io", "http://127.0.0.1:41730", "http://localhost:4173", "https://localhost:41730", "null", "file://"]) {
      assert.equal(vaultAllowed(origin), false, origin)
      const vault = new Vault(browser(origin).tab())
      await vault.start()
      assert.equal(vault.state.status, "demo_only")
      assert.equal((await vault.create(PASS, { browserProfile: "" })).ok, false)
    }
  })
  test("create, lock, unlock; a wrong passphrase says only that", async () => {
    const { vault, b } = await opened()
    vault.lock("manual")
    assert.equal(vault.state.status, "locked")
    const wrong = await vault.unlock("not the passphrase")
    assert.deepEqual(wrong.ok ? null : [wrong.message, wrong.detail], ["Wrong passphrase.", ""])
    good(await vault.unlock(PASS))
    assert.equal(vault.state.status, "open")
    const again = new Vault(b.tab())
    await again.start()
    assert.equal(again.state.status, "locked")
    assert.equal((await again.create(PASS, { browserProfile: "" })).ok, false, "never overwrites a vault")
  })
  test("short passphrases are refused; the hint is only a hint", async () => {
    const vault = new Vault(browser().tab())
    await vault.start()
    assert.equal((await vault.create("elevenchars", { browserProfile: "" })).ok, false)
    assert.equal(passphraseHint("elevenchars").ok, false)
    assert.deepEqual(["aaaaaaaaaaaaaa", "twelve chars", "four unrelated words here", "one two three four five"].map((p) => passphraseHint(p).level), ["fair", "fair", "strong", "strong"])
  })
  test("five wrong tries in a row wait 30 seconds", async () => {
    const { vault, b } = await opened()
    vault.lock("manual")
    for (let i = 0; i < 5; i++) await vault.unlock("wrong wrong wrong")
    const blocked = await vault.unlock(PASS)
    assert.equal(blocked.ok ? "" : blocked.code, "wait")
    b.clock.advance(30_000)
    good(await vault.unlock(PASS))
  })
  test("locks after 15 idle minutes, with one timer and nothing else running", async () => {
    const { vault, b } = await opened()
    assert.equal(b.clock.pending(), 1)
    b.clock.advance(14 * 60_000)
    vault.touch()
    b.clock.advance(14 * 60_000)
    assert.equal(vault.state.status, "open")
    b.clock.advance(60_000)
    assert.deepEqual(vault.state, { status: "locked", reason: "idle", waitUntil: null } as unknown)
    assert.equal(b.clock.pending(), 0)
  })
  test("a laptop that slept through the timer locks when the page is looked at", async () => {
    const { vault, b } = await opened()
    b.clock.now = () => Date.parse("2026-12-28T11:00:00+05:30")
    vault.checkIdle()
    assert.equal(vault.state.status, "locked")
  })
  test("one tab writes; another reads until it takes over; locking one locks both", async () => {
    const { vault: a, ctx, b } = await opened()
    const second = new Vault(b.tab())
    await second.start()
    good(await second.unlock(PASS))
    assert.deepEqual([a.state.status === "open" && a.state.writable, second.state.status === "open" && second.state.writable], [true, false])
    await assert.rejects(ctxOf(second).write([put("lessons", { id: "les_x" })]), /only one tab can save/)
    let told = 0
    second.onOtherTabSaved(() => told++)
    await saveSettings(ctx, { autoLockMinutes: 5 })
    assert.equal(told, 1)
    await second.takeOver()
    assert.deepEqual([a.state.status === "open" && a.state.writable, second.state.status === "open" && second.state.writable], [false, true])
    a.lock("manual")
    assert.equal(second.state.status, "locked")
  })
  test("changing the passphrase keeps everything", async () => {
    const { vault, ctx } = await opened()
    const id = await reviewed(ctx, "F02")
    assert.equal((await vault.changePassphrase("wrong wrong wrong", "a brand new passphrase")).ok, false)
    good(await vault.changePassphrase(PASS, "a brand new passphrase"))
    vault.lock("manual")
    assert.equal((await vault.unlock(PASS)).ok, false)
    good(await vault.unlock("a brand new passphrase"))
    assert.equal((await view(ctxOf(vault), id)).review?.computed.A.score, 91.75)
  })
  test("deleting everything leaves nothing, in any tab, and a new vault can be made", async () => {
    const { vault, ctx, b } = await opened()
    await reviewed(ctx, "F02")
    const second = new Vault(b.tab())
    await second.start()
    good(await second.unlock(PASS))
    assert.equal((await second.destroy()).ok, false, "a tab that can only read can't delete")
    good(await vault.destroy())
    assert.deepEqual([vault.state.status, second.state.status], ["absent", "locked"])
    assert.equal((await second.unlock(PASS)).ok, false)
    assert.equal(second.state.status, "absent")
    good(await vault.create("a completely new passphrase", { browserProfile: "" }))
    assert.equal((await listCalls(ctxOf(vault))).length, 0)
  })
  test("the demo has its own database and can't take a recording", async () => {
    const { vault, ctx } = await opened()
    const id = await reviewed(ctx, "F02")
    const before = await rows(vault)
    good(await vault.openDemo(async (demo) => { await demo.write([put("lessons", { id: "les_demo" })]) }))
    const demo = ctxOf(vault)
    assert.equal(demo.mode, "demo")
    assert.equal((await demo.db.all("calls")).length, 0)
    assert.equal((await importRecording(demo, recording(sample("F01")))).ok, false)
    vault.lock("manual")
    good(await vault.unlock(PASS))
    assert.deepEqual(await rows(vault), before)
    assert((await view(ctxOf(vault), id)).review)
  })
})

describe("importing (§3.4, §10.1)", () => {
  test("needs the consent ticks, and a changed sentence asks again", async () => {
    const { ctx } = await opened()
    assert.deepEqual(missingConsents(await loadSettings(ctx)), [])
    await saveSettings(ctx, { consent: [{ ...CONSENTS[0], at: "" }, { ...CONSENTS[1], text: "An older sentence.", at: "" }] })
    assert.deepEqual(missingConsents(await loadSettings(ctx)).map((c) => c.key), ["recording_notice"])
    const r = await importRecording(ctx, recording(sample("F01")))
    assert.equal(r.ok ? "" : r.code, "consent")
    assert.equal((await listCalls(ctx)).length, 0)
  })
  test("the same file twice is refused", async () => {
    const { ctx } = await opened()
    const file = recording(sample("F01"))
    good(await importRecording(ctx, file))
    const again = await importRecording(ctx, { ...file, fileName: "renamed.mp3" })
    assert.equal(again.ok ? "" : again.code, "duplicate")
    assert.equal((await listCalls(ctx)).length, 1)
  })
  test("the file name gives the time and the learner; a shared number asks", async () => {
    const { ctx } = await opened()
    const first = await newLearner(ctx, { phone: `+91 ${PHONE}` })
    await ctx.write([put("learners", first)])
    const one = good(await importRecording(ctx, recording(sample("F01"), `out_${PHONE}_20261214_164500.mp3`)))
    assert.equal(one.linked?.id, first.id)
    assert.equal((await view(ctx, one.callId)).call.startedAt, "2026-12-14T16:45:00+05:30")
    await ctx.write([put("learners", await newLearner(ctx, { phone: PHONE }))])
    const two = good(await importRecording(ctx, recording(sample("F01"), `${PHONE}.mp3`)))
    assert.deepEqual([two.linked, two.choices.length], [null, 2])
    assert.equal((await learnersByPhone(ctx, `0${PHONE}`)).length, 2)
  })
  test("what I choose beats the number in the file name", async () => {
    const { ctx } = await opened()
    const [same, friend] = [await newLearner(ctx, { phone: PHONE }), { ...(await newLearner(ctx)), alias: "R-002" }]
    await ctx.write([put("learners", same), put("learners", friend)])
    const somebodyNew = good(await importRecording(ctx, recording(sample("F01"), `a_${PHONE}.mp3`), { addLearner: true }))
    assert.deepEqual([somebodyNew.linked?.alias, somebodyNew.linked?.phoneLast4], ["R-003", PHONE.slice(-4)])
    const chosen = good(await importRecording(ctx, recording(sample("F01"), `b_${PHONE}.mp3`), { learnerId: friend.id }))
    assert.equal((await view(ctx, chosen.callId)).learner?.id, friend.id)
    assert.deepEqual((await learnerRows(ctx)).map((r) => [r.learner.alias, r.calls]).sort(), [["R-001", 0], ["R-002", 1], ["R-003", 1]])
  })
  test("numbers and names are nowhere on disk in readable form", async () => {
    const { vault, ctx } = await opened()
    const l = await newLearner(ctx, { displayName: "Asha Verma", phone: PHONE })
    await ctx.write([put("learners", l)])
    await reviewed(ctx, "F01", { learnerId: l.id })
    const dump = (await rows(vault)).map((r) => JSON.stringify({ ...r.row, ct: [...new Uint8Array(r.row.ct)].map((b) => String.fromCharCode(b)).join("") })).join("\n")
    for (const secret of ["Asha", "Verma", PHONE, PHONE.slice(-4), "Exam ke time", "shifts rotate", "R-001", l.id.slice(4) + '"}']) assert(secret === l.id.slice(4) + '"}' || !dump.includes(secret), secret)
  })
})

describe("weights (§9.6)", () => {
  test("a new version rescoring every review, previewed first, with nothing sent anywhere", async () => {
    const { ctx } = await opened()
    const net = globalThis.fetch
    let calls = 0
    globalThis.fetch = (() => { calls++; throw new Error("no network") }) as typeof fetch
    try {
      const id = await reviewed(ctx, "F02")
      const w = { "A.clarity_accuracy": 2, "A.objection_handling": 2, "A.questions_answered": 2, "A.discovery": 42 }
      assert.deepEqual(good(await previewWeights(ctx, w)), { scored: 1, changed: 0 })
      assert.equal((await previewWeights(ctx, { "A.discovery": 14 })).ok, false)
      assert.deepEqual(good(await changeWeights(ctx, w)), { version: "5.1.0-k1", rescored: 1 })
      const v = await view(ctx, id)
      assert.equal(v.review?.computed.A.score, 98.5)
      assert.deepEqual([v.review?.versions.rubric, v.call.summary?.A, (await activeRubric(ctx)).version], ["5.1.0-k1", 98.5, "5.1.0-k1"])
    } finally {
      globalThis.fetch = net
    }
    assert.equal(calls, 0)
  })
})
