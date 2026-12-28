/** A small fix and a review, through the same services the page uses. */
import "fake-indexeddb/auto"
import { test } from "node:test"
import assert from "node:assert/strict"
import { deepCopy } from "./helpers"
import { rubric, sample, tiny } from "./pipeline"
import { bringUpToDate, confirmSpeakers, editTurn, recordCheck, swapAllSpeakers } from "../../src/services/calls"
import { decideFlag, submitAnswer, wrongRecording } from "../../src/services/review"
import { learnerView, newLearner, projectionOps } from "../../src/services/learners"
import { loadSettings, REVIEW_RULES, saveSettings } from "../../src/services/settings"
import type { Ctx } from "../../src/services/context"
import { recompute } from "../../src/domain/review"
import { put } from "../../src/infra/db"
import type { Review, Settings } from "../../src/domain/types"
import { add, answerTo, ctxOf, exchange, freshBrowser, good, opened, PASS, reviewed, view } from "./session"

freshBrowser()

const line = async (ctx: Ctx, id: string, turnId: string) => (await view(ctx, id)).transcript?.turns.find((t) => t.id === turnId)?.text ?? ""
const swap = async (ctx: Ctx, id: string, turnId: string, from: string, to: string) => {
  const text = await line(ctx, id, turnId)
  assert(text.includes(from), `${turnId} says "${text}"`)
  return good(await editTurn(ctx, id, turnId, { text: text.replace(from, to) }))
}
const linked = async (name: string) => {
  const { vault, ctx } = await opened()
  const l = await newLearner(ctx)
  await ctx.write([put("learners", l)])
  const id = await reviewed(ctx, name, { learnerId: l.id })
  good(await confirmSpeakers(ctx, id))
  const brief = async (c = ctx) => {
    const lv = await learnerView(c, l.id)
    assert(lv)
    return lv.brief
  }
  return { vault, ctx, id, l, brief }
}

test("a small fix keeps the call reviewed, its scores, and their question at the top of the brief", async () => {
  const { ctx, id, brief } = await linked("F01")
  assert.deepEqual(await swap(ctx, id, "t002", "swap", "change"), { review: "stands", strategy: "untouched" })
  const v = await view(ctx, id)
  assert.deepEqual([v.call.status, v.review?.stale, v.transcript?.revision], ["reviewed", false, 2])
  assert.deepEqual((await brief()).open.map((l) => [l.text, l.note]), [["exam timing", '"Exam ke time bhi shift change karna padega?"']])

  const scored = await reviewed(ctx, "F02")
  good(await confirmSpeakers(ctx, scored))
  const before = (await view(ctx, scored)).call.summary
  await swap(ctx, scored, "t003", "abhi", "ab")
  assert.deepEqual((await view(ctx, scored)).call.summary, before)
})

test("a corrected time moves what I owe", async () => {
  const { ctx, id, brief } = await linked("F01")
  assert.match((await brief()).iOwe[0]?.note ?? "", /6:00 pm/)
  await swap(ctx, id, "t007", "chhe", "saat")
  assert.match((await brief()).iOwe[0]?.note ?? "", /7:00 pm/)
})

test("swapping the speakers outdates the review, and swapping them back settles it", async () => {
  const { ctx, id } = await linked("F02")
  const before = (await view(ctx, id)).review
  good(await swapAllSpeakers(ctx, id))
  const wrong = await view(ctx, id)
  assert.deepEqual([wrong.call.status, wrong.review?.stale], ["stale", true])
  good(await swapAllSpeakers(ctx, id))
  const back = await view(ctx, id)
  assert.deepEqual([back.call.status, back.review?.ratings, back.review?.computed], ["reviewed", before?.ratings, before?.computed])
})

test("a repair pasted after a fix keeps the fix, the repair and everything else", async () => {
  const { ctx } = await opened()
  const s = deepCopy(sample("F02"))
  s.review.ratings["A.discovery"] = { r: 4, why: "x", ev: ["g3|aapka budget kitna hai"] }
  const id = await add(ctx, s)
  await exchange(ctx, id, s)
  await swap(ctx, id, "t003", "abhi", "ab")
  const before = (await view(ctx, id)).review
  const { packet } = await view(ctx, id)
  // Gemini still quotes the words it was given.
  const fix = { packetId: packet?.id, callId: id, step: "review", ratings: [{ criterionId: "A.discovery", status: "rated", rating: 3, landed: null, reason: "Asked why.", evidence: [{ g: "g3", quote: "MBA abhi kyun karna hai?" }], responseEvidence: [], betterLine: null, confidence: "high" }] }
  assert.equal(good(await submitAnswer(ctx, id, JSON.stringify(fix))).kind, "accepted")
  const after = (await view(ctx, id)).review
  const rated = after?.ratings.find((x) => x.criterionId === "A.discovery")
  assert.deepEqual([rated?.rating, rated?.evidence[0]?.quote], [3, "MBA ab kyun karna hai?"])
  assert.deepEqual([after?.stale, after?.moments, after?.questions, after?.promises], [false, before?.moments, before?.questions, before?.promises])
})

test("Gemini isn't asked to repair what I corrected", async () => {
  const { ctx } = await opened()
  await saveSettings(ctx, { repairRounds: 2 })
  const s = deepCopy(sample("F11"))
  s.review.ratings["A.next_step"] = { r: 2, why: "x", ev: ["g7|kal subah tak bhej dunga"] }
  const id = await add(ctx, s)
  const first = await exchange(ctx, id, s)
  assert(first.kind === "accepted" && first.repair)
  await swap(ctx, id, "t006", "issue hai", "issue nahi hai")
  const { packet } = await view(ctx, id)
  const fix = { packetId: packet?.id, callId: id, step: "review", ratings: [{ criterionId: "A.next_step", status: "rated", rating: 2, landed: null, reason: "A clear action and time.", evidence: [{ g: "g7", quote: "Main aaj shaam chhe baje tak fee breakup bhej dunga." }], responseEvidence: [], betterLine: null, confidence: "high" }] }
  const done = good(await submitAnswer(ctx, id, JSON.stringify(fix)))
  assert(done.kind === "accepted")
  assert(done.report.rejections.some((r) => r.kind === "line_corrected"))
  assert.equal(done.repair, null)
})

test("so does a repaired strategy", async () => {
  const { ctx } = await opened()
  const id = await reviewed(ctx, "F01")
  const s = deepCopy(sample("F01"))
  if (s.strategy) s.strategy.hypotheses[1]!.ev = ["g1|kabhi bola hi nahi"]
  const first = await exchange(ctx, id, s, "strategy")
  assert(first.kind === "accepted" && first.repair)
  await swap(ctx, id, "t002", "swap", "change")
  const { packet } = await view(ctx, id)
  assert.equal(good(await submitAnswer(ctx, id, answerTo(packet!, sample("F01")))).kind, "accepted")
  const { strategy } = await view(ctx, id)
  assert.equal(strategy?.read.hypotheses.length, 3)
  assert.deepEqual([strategy?.read.hypotheses[0]?.evidence[0]?.quote, strategy?.fixes.map((f) => f.turnId)], ["Exam ke time bhi shift change karna padega?", ["t002"]])
})

test("a flag I decided, and one I only listened to, follow the words they were about", async () => {
  const { ctx, id } = await linked("F03")
  const flags = async () => Object.fromEntries(((await view(ctx, id)).review?.flags ?? []).filter((f) => f.severity === "hard").map((f) => [f.code, f]))
  const { false_urgency: urgency, hidden_total: total } = await flags()
  assert(urgency && total)
  good(await recordCheck(ctx, id, urgency.evidence[0]!.turnId, "confirmed", "audio"))
  good(await decideFlag(ctx, id, urgency.id, "confirmed"))
  const states = async () => { const f = await flags(); return [f.false_urgency?.state, f.hidden_total?.state] }
  const [first, second] = await states()
  assert.equal(first, "confirmed")
  const at = urgency.evidence[0]!.turnId
  await swap(ctx, id, at, "bahut aaram se", "bilkul aaram se")
  assert.deepEqual(await states(), [first, second], "a small fix changes nothing")
  await swap(ctx, id, at, "ho jayega", "nahi ho jayega")
  assert.equal((await flags()).false_urgency?.state, "needs_audio_check")
  await swap(ctx, id, at, "nahi ho jayega", "ho jayega")
  assert.deepEqual(await states(), [first, second], "undone")
})

test("a vault from before this rule gets back what small fixes had removed, once", async () => {
  const { vault, ctx, id, l, brief } = await linked("F01")
  const whole = (await view(ctx, id)).review as Review
  await swap(ctx, id, "t002", "swap", "change")
  // What the first version would have saved: the question gone, the call marked, and none of today's fields.
  const v = await view(ctx, id)
  const { outdated: _, momentVerdicts: __, ...cut } = recompute(whole, { transcript: v.transcript!, judged: null, rubric, call: v.call, learnerNames: [], now: ctx.now() })
  const old = { ...cut, flags: cut.flags.map(({ decision: ___, ...f }) => f) } as unknown as Review
  const call = { ...v.call, status: "stale" as const }
  const { reviewRules: ____, ...settings } = await loadSettings(ctx)
  await ctx.write([put("reviews", old), put("calls", call), put("settings", settings as Settings), ...(await projectionOps(ctx, l.id, { replace: [{ call, review: old, transcript: v.transcript!, strategy: null }] }))])
  assert.deepEqual((await brief()).open, [], "as it was left")

  vault.lock("manual")
  good(await vault.unlock(PASS))
  const now = ctxOf(vault)
  assert.equal(await bringUpToDate(now), 1)
  const back = await view(now, id)
  assert.deepEqual([back.call.status, back.review?.stale, back.review?.questions.length], ["reviewed", false, 1])
  assert.deepEqual((await brief(now)).open.map((x) => x.text), ["exam timing"])
  assert.equal((await loadSettings(now)).reviewRules, REVIEW_RULES)
  assert.equal(await bringUpToDate(now), 0)
})

test("a new vault has nothing to bring up to date", async () => {
  const { ctx } = await opened()
  assert.equal((await loadSettings(ctx)).reviewRules, REVIEW_RULES)
})

test("a shorter transcript from a wrong recording is never mistaken for the one that was judged", async () => {
  const { ctx } = await opened()
  const id = await add(ctx, sample("F01"))
  await exchange(ctx, id, tiny("W", "2026-12-14T16:45:00+05:30", ["C: Namaste", "L: Haan ji"]))
  good(await wrongRecording(ctx, id))
  // Nothing in the first two lines is cited, so only the missing third line gives the wrong one away.
  await exchange(ctx, id, tiny("R", "2026-12-14T16:45:00+05:30", ["C: Kaise hain aap?", "L: Theek hoon", "L: Exam ke time shift swap karna padega?"], { questions: [{ q: "g3", topic: "exam timing", answer: [], status: "open", confirmed: null }] }))
  assert.deepEqual(await swap(ctx, id, "t003", "swap", "change"), { review: "stands", strategy: "untouched" })
  assert.equal((await view(ctx, id)).review?.questions[0]?.question.quote, "Exam ke time shift change karna padega?")
})
