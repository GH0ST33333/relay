import "fake-indexeddb/auto"
import { describe, test } from "node:test"
import assert from "node:assert/strict"
import { deepCopy } from "./helpers"
import { sample } from "./pipeline"
import { confirmSpeakers, editTurn, linkLearner, recordCheck, setPurpose, swapAllSpeakers, updateCall } from "../../src/services/calls"
import { decideFlag, markCopied, overrideRating, preparePacket, wrongRecording } from "../../src/services/review"
import { dismissCue, learnerView, newLearner, setContactState, setHypothesis, setPhone, setPromiseState } from "../../src/services/learners"
import { approveLesson, listLessons, switchLesson } from "../../src/services/memory"
import { planCallDeletion, planLearnerDeletion, runDeletion } from "../../src/services/deletion"
import { put, STORE_NAMES } from "../../src/infra/db"
import type { Review, StrategistPlan, Transcript } from "../../src/domain/types"
import { add, ctxOf, exchange, freshBrowser, good, opened, PASS, reviewed, rows, view } from "./session"

freshBrowser()

describe("my corrections (§5.11, §7.5, §9.5, F11)", () => {
  /** F11 with its strategy, linked to a learner. */
  const planned = async () => {
    const { vault, ctx } = await opened()
    const l = await newLearner(ctx)
    await ctx.write([put("learners", l)])
    const id = await reviewed(ctx, "F11", { learnerId: l.id })
    good(await confirmSpeakers(ctx, id))
    await exchange(ctx, id, sample("F11"), "strategy")
    const learner = async () => {
      const lv = await learnerView(ctx, l.id)
      assert(lv)
      return lv
    }
    return { vault, ctx, id, l, learner }
  }
  const HAI = "EMI ka issue hai. Bas exam dates pehle pata honi chahiye."
  const NAHI = "EMI ka issue nahi hai. Bas exam dates pehle pata honi chahiye."

  test("fixing the dropped 'nahi' sets the EMI advice aside; undoing it brings everything back", async () => {
    const { ctx, id, learner } = await planned()
    const before = await view(ctx, id)
    assert.match((await learner()).brief.ask?.text ?? "", /Monthly/)
    assert.deepEqual(good(await editTurn(ctx, id, "t006", { text: NAHI }, "audio")), { review: "trimmed", strategy: "trimmed" })
    const v = await view(ctx, id)
    assert.deepEqual([v.call.status, v.review?.stale, v.strategy?.withdrawn, v.strategy?.setAside.length, v.transcript?.revision, v.checks[0]?.how], ["stale", true, null, 9, 2, "audio"])
    assert.deepEqual({ ...v.plan, updatedAt: "" }, { ...before.plan, updatedAt: "" }, "what Gemini wrote is never changed")
    assert.equal(v.call.summary?.hasStrategy, true)
    const lv = await learner()
    assert.deepEqual([lv.brief.ask, lv.brief.opener], [null, null])
    assert.equal(lv.records.hypotheses.find((h) => /EMI/.test(h.statement))?.status, "contradicted")
    assert.deepEqual(good(await editTurn(ctx, id, "t006", { text: HAI })), { review: "restored", strategy: "restored" })
    const back = await view(ctx, id)
    assert.deepEqual([back.call.status, back.review?.stale, back.transcript?.revision], ["reviewed", false, 3])
    assert.deepEqual(back.strategy, before.strategy)
    assert.deepEqual(back.review?.ratings, before.review?.ratings)
    assert.match((await learner()).brief.ask?.text ?? "", /Monthly/)
    assert.equal((await ctx.db.by("transcripts", "callId", id)).length, 3, "every revision is kept")
  })
  test("a small fix leaves the strategy and the brief standing, fix after fix", async () => {
    const { ctx, id, learner } = await planned()
    const before = (await learner()).brief
    const both = { review: "stands", strategy: "stands" }
    assert.deepEqual(good(await editTurn(ctx, id, "t006", { text: "EMI ka problem hai. Bas exam dates pehle pata honi chahiye." })), both)
    assert.deepEqual(good(await editTurn(ctx, id, "t002", { text: "Exam ke time bhi shift change karna padega?" })), both)
    assert.deepEqual(good(await editTurn(ctx, id, "t009", { text: "Calendar ko bhi ab aapki shift poochni padegi." })), { review: "untouched", strategy: "untouched" }, "neither quotes that line")
    const { brief, records } = await learner()
    assert.deepEqual([brief.ask, brief.opener, brief.avoid], [before.ask, before.opener, before.avoid])
    assert.deepEqual(records.hypotheses.find((h) => /comfortably afford/.test(h.statement))?.evidence.map((e) => e.quote), ["EMI ka problem hai"])
    assert.deepEqual((await view(ctx, id)).strategy?.fixes.map((f) => f.turnId), ["t002", "t006"])
  })
  test("changing who said it withdraws the strategy, and my words stop counting as their worry", async () => {
    const { ctx, id, learner } = await planned()
    assert.equal(good(await editTurn(ctx, id, "t006", { speaker: "counsellor" })).strategy, "withdrawn")
    assert.equal((await view(ctx, id)).call.summary?.hasStrategy, false)
    const { brief, records } = await learner()
    assert.deepEqual([brief.ask, brief.opener], [null, null])
    assert(!brief.read.some((l) => /EMI|afford/.test(l.text)), JSON.stringify(brief.read))
    assert(!records.hypotheses.some((h) => /EMI/.test(h.statement) && !["contradicted", "retired"].includes(h.status)))
    assert.equal(good(await editTurn(ctx, id, "t006", { speaker: "learner" })).strategy, "restored")
    assert.equal((await view(ctx, id)).strategy?.withdrawn, null)
  })
  test("a guess I dropped stays dropped when a new review drops the one beside it", async () => {
    const { ctx, id, l, learner } = await planned()
    const mine = (await learner()).records.hypotheses.find((h) => /comfortably afford/.test(h.statement))
    await setHypothesis(ctx, l.id, mine!.id, { status: "retired", statement: null })
    const calmer = deepCopy(sample("F11"))
    calmer.review.learner.fear = null
    await exchange(ctx, id, calmer, "review_text")
    const { brief, records } = await learner()
    assert.deepEqual(records.hypotheses.filter((h) => /comfortably afford/.test(h.statement)).map((h) => [h.id, h.status]), [[mine!.id, "retired"]])
    assert(!brief.read.some((x) => /afford/.test(x.text)))
  })
  test("a strategy the first version withdrew is back, without doing anything", async () => {
    const { vault, ctx, id, learner } = await planned()
    good(await editTurn(ctx, id, "t006", { text: "EMI ka problem hai. Bas exam dates pehle pata honi chahiye." }))
    const { plan } = await view(ctx, id)
    // That version saved the withdrawal on the record itself.
    await ctx.write([put("plans", { ...plan!, stale: true } as StrategistPlan)])
    vault.lock("manual")
    good(await vault.unlock(PASS))
    const again = await view(ctxOf(vault), id)
    assert.deepEqual([again.strategy?.withdrawn, again.strategy?.setAside], [null, []])
    assert.match((await learner()).brief.ask?.text ?? "", /Monthly/)
  })
  test("it is compared with the words it was written from, even after an import was undone and the numbering began again", async () => {
    const { ctx } = await opened()
    const id = await add(ctx, sample("F11"))
    // The wrong call's transcript is revision 1 too.
    await exchange(ctx, id, sample("F01"))
    good(await wrongRecording(ctx, id))
    await exchange(ctx, id, sample("F11"))
    await exchange(ctx, id, sample("F11"), "strategy")
    assert.deepEqual((await ctx.db.by<"transcripts", Transcript>("transcripts", "callId", id)).map((t) => t.revision), [1, 1])
    good(await editTurn(ctx, id, "t006", { text: "EMI ka problem hai. Bas exam dates pehle pata honi chahiye." }))
    assert.deepEqual((await view(ctx, id)).strategy?.fixes, [{ turnId: "t006", parts: [{ was: "EMI ka issue hai", now: "EMI ka problem hai" }] }])
  })
  test("correcting a speaker and putting it back", async () => {
    const { ctx } = await opened()
    const id = await reviewed(ctx, "F02")
    good(await confirmSpeakers(ctx, id))
    const before = (await view(ctx, id)).review
    good(await editTurn(ctx, id, "t027", { speaker: "learner" }))
    const wrong = (await view(ctx, id)).review
    assert.equal(wrong?.ratings.find((r) => r.criterionId === "B.learner_voiced_plan")?.status, "unknown")
    good(await editTurn(ctx, id, "t027", { speaker: "counsellor" }))
    const after = (await view(ctx, id)).review
    assert.deepEqual(after?.ratings, before?.ratings)
    assert.deepEqual(after?.computed, before?.computed)
    good(await swapAllSpeakers(ctx, id))
    assert.equal((await view(ctx, id)).transcript?.turns[0]?.speaker, "learner")
  })
  test("my rating is kept beside Gemini's, drafts a lesson, and survives a lock", async () => {
    const { vault, ctx } = await opened()
    const id = await reviewed(ctx, "F02")
    const { lesson } = good(await overrideRating(ctx, id, "A.objection_handling", { rating: 4, status: "rated", note: "asking about the pause is enough" }, "too_harsh"))
    assert.match(lesson?.text ?? "", /For "Objection handling", asking about the pause is enough\. Example: ".*" should be about 4, not 3\./)
    assert.equal(lesson?.approved, false)
    vault.lock("manual")
    good(await vault.unlock(PASS))
    const r = (await view(ctxOf(vault), id)).review?.ratings.find((x) => x.criterionId === "A.objection_handling")
    assert.deepEqual([r?.rating, r?.myOverride?.rating], [3, 4])
    assert.equal((await view(ctxOf(vault), id)).review?.computed.A.score, 91.75 + (12 * 25) / 100)
    good(await overrideRating(ctxOf(vault), id, "A.objection_handling", null, "other"))
    assert.equal((await view(ctxOf(vault), id)).review?.computed.A.score, 91.75)
  })
  test("an approved lesson goes into the next review message; a switched-off one doesn't", async () => {
    const { ctx } = await opened()
    const id = await reviewed(ctx, "F14")
    const flag = (await view(ctx, id)).review?.flags[0]
    const { lesson } = good(await decideFlag(ctx, id, flag!.id, "disputed", "flag_wrong_deadline_was_real"))
    const next = await add(ctx, sample("F01"))
    const text = async () => good(await preparePacket(ctx, next, "review")).text ?? ""
    assert.doesNotMatch(await text(), /real intake or exam deadline/)
    await approveLesson(ctx, lesson!.id, lesson!.text)
    assert.match(await text(), /- A real intake or exam deadline stated with its date is not false urgency\./)
    await switchLesson(ctx, lesson!.id, false)
    assert.doesNotMatch(await text(), /real intake or exam deadline/)
    await switchLesson(ctx, lesson!.id, true)
    good(await markCopied(ctx, good(await preparePacket(ctx, next, "review")).id, "packet_copied"))
    assert.equal((await listLessons(ctx))[0]?.timesApplied, 1)
  })
  test("F14: undecided, heard, confirmed, disputed: each step is dated and the score follows", async () => {
    const { ctx } = await opened()
    const id = await reviewed(ctx, "F14")
    good(await confirmSpeakers(ctx, id))
    const now = async () => (await view(ctx, id)).review as Review
    assert.deepEqual([(await now()).computed.callScore, (await now()).computed.integrity], [null, "pending"])
    good(await recordCheck(ctx, id, "t029", "confirmed", "audio"))
    assert.equal((await now()).flags[0]?.state, "needs_source")
    assert.equal((await now()).computed.callScore, null, "hearing the words doesn't decide whether they were true")
    const flagId = (await now()).flags[0]!.id
    good(await decideFlag(ctx, id, flagId, "confirmed"))
    assert.deepEqual([(await now()).computed.blend, (await now()).computed.callScore, (await now()).computed.integrity], [86, 60, "flagged"])
    good(await decideFlag(ctx, id, flagId, "disputed", "flag_wrong_deadline_was_real"))
    assert.deepEqual([(await now()).computed.callScore, (await now()).flags[0]?.history.length], [86, 4])
  })
  test("a different purpose changes what applies, and no message is sent", async () => {
    const { ctx } = await opened()
    const id = await reviewed(ctx, "F02")
    good(await setPurpose(ctx, id, "fee_clarification"))
    assert.equal((await view(ctx, id)).review?.computed.A.applicable, 5)
    good(await setPurpose(ctx, id, null))
    assert.equal((await view(ctx, id)).review?.computed.A.applicable, 9)
    assert.equal((await ctx.db.all("audit")).length, 1)
  })
  test("a corrected call date moves the promise with it", async () => {
    const { ctx } = await opened()
    const id = await reviewed(ctx, "F01")
    good(await updateCall(ctx, id, { startedAt: "2026-12-20T11:00:00+05:30" }))
    assert.equal((await view(ctx, id)).review?.promises[0]?.dueAt, "2026-12-20T18:00:00+05:30")
  })
})

describe("learner edits survive the next review (§10)", () => {
  test("a promise I marked done and a guess I retired stay that way", async () => {
    const { ctx } = await opened()
    const l = await newLearner(ctx)
    await ctx.write([put("learners", l)])
    await reviewed(ctx, "F10a", { learnerId: l.id })
    const first = await learnerView(ctx, l.id)
    const promise = first!.records.promises[0]!
    const fear = first!.records.hypotheses.find((h) => h.kind === "fear")!
    await setPromiseState(ctx, l.id, promise.id, "done")
    await setHypothesis(ctx, l.id, fear.id, { status: "retired", statement: null })
    await reviewed(ctx, "F10b", { learnerId: l.id })
    const after = await learnerView(ctx, l.id)
    assert.equal(after?.records.promises.find((p) => p.id === promise.id)?.myState, "done")
    assert.equal(after?.records.hypotheses.find((h) => h.id === fear.id)?.status, "retired")
    assert.equal(after?.records.questions[0]?.mentions.length, 2)
  })
  test("a cue is proposed once; confirming or dismissing settles it", async () => {
    const { ctx } = await opened()
    const l = await newLearner(ctx)
    await ctx.write([put("learners", l)])
    const id = await reviewed(ctx, "F08", { learnerId: l.id })
    const cue = async () => (await learnerView(ctx, l.id))?.proposals ?? []
    assert.deepEqual((await cue()).map((p) => p.state), ["opt_out"])
    good(await setContactState(ctx, l.id, { state: "opt_out", channel: null, source: { callId: id, turnId: "t004" }, resumeAt: null, since: "2026-12-13T10:40:00+05:30" }))
    assert.deepEqual(await cue(), [])
    good(await setContactState(ctx, l.id, { state: "open", channel: null, source: "me", resumeAt: null, since: "2026-12-01T00:00:00+05:30" }))
    assert.equal((await cue()).length, 1)
    good(await dismissCue(ctx, l.id, id, "t004"))
    assert.deepEqual(await cue(), [])
  })
  test("moving a call to another learner moves everything that came from it", async () => {
    const { ctx } = await opened()
    const [a, b] = [await newLearner(ctx), { ...(await newLearner(ctx)), alias: "R-002" }]
    await ctx.write([put("learners", a), put("learners", b)])
    const id = await reviewed(ctx, "F01", { learnerId: a.id })
    await exchange(ctx, id, sample("F01"), "strategy")
    good(await linkLearner(ctx, id, b))
    assert.deepEqual([(await learnerView(ctx, a.id))?.records.questions.length, (await learnerView(ctx, b.id))?.records.questions.length], [0, 1])
    // The strategy is filed under the new learner too, so the old one can be deleted without taking it.
    assert.equal((await view(ctx, id)).plan?.learnerId, b.id)
    good(await runDeletion(ctx, { kind: "learner", id: a.id }))
    assert.equal((await learnerView(ctx, b.id))?.brief.opener?.text, sample("F01").strategy?.next.opener)
    assert.equal((await setPhone(ctx, a.id, "12345")).ok, false)
  })
})

describe("deletion (§4.8)", () => {
  test("a learner: the preview names everything, and afterwards nothing of theirs is left", async () => {
    const { vault, ctx } = await opened()
    const [l, other] = [await newLearner(ctx), { ...(await newLearner(ctx)), alias: "R-002" }]
    await ctx.write([put("learners", l), put("learners", { ...other, linkedLearnerIds: [l.id] })])
    const keep = await reviewed(ctx, "F02", { learnerId: other.id })
    const id = await reviewed(ctx, "F01", { learnerId: l.id })
    await exchange(ctx, id, sample("F01"), "strategy")
    const { lesson } = good(await overrideRating(ctx, id, "A.next_step", { rating: 3, status: "rated", note: "a time is enough" }, "too_harsh"))
    await ctx.write([put("playbook", { id: "pbk_1", source: { callId: id, turnIds: [] }, counterExamples: [] }), put("playbook", { id: "pbk_2", source: { callId: keep, turnIds: [] }, counterExamples: [{ callId: id, turnIds: [] }] })])
    const plan = await planLearnerDeletion(ctx, l.id)
    const count = (label: string) => plan?.lines.find((x) => x.label === label)?.count
    assert.deepEqual([count("calls"), count("reviews"), count("strategies"), count("questions"), count("promises"), count("lessons learned only from this"), count("playbook items quoting this")], [1, 1, 1, 1, 2, 1, 1])
    const before = new Set((await rows(vault)).map((r) => `${r.store}|${r.row.id}`))
    good(await runDeletion(ctx, { kind: "learner", id: l.id }))
    for (const store of STORE_NAMES) {
      for (const r of store === "audio" ? [] : await ctx.db.all<{ id: string }>(store)) {
        if (store === "audit") continue
        assert(!JSON.stringify(r).includes(id) && !JSON.stringify(r).includes(l.id), `${store} still mentions them`)
      }
    }
    assert.equal(await ctx.db.get("lessons", lesson!.id), null)
    assert((await view(ctx, keep)).review, "the other learner is untouched")
    assert(before.size > (await rows(vault)).length)
  })
  test("one call: its learner's records shrink to what the other calls say, and an opt-out outlives it", async () => {
    const { ctx } = await opened()
    const l = await newLearner(ctx)
    await ctx.write([put("learners", l)])
    await reviewed(ctx, "F10a", { learnerId: l.id })
    const second = await reviewed(ctx, "F10b", { learnerId: l.id })
    good(await setContactState(ctx, l.id, { state: "opt_out", channel: null, source: { callId: second, turnId: "t004" }, resumeAt: null }))
    assert((await planCallDeletion(ctx, second))?.lines.some((x) => x.label === "calls"))
    good(await runDeletion(ctx, { kind: "call", id: second }))
    const v = await learnerView(ctx, l.id)
    assert.deepEqual([v?.calls.length, v?.records.promises.map((p) => p.state), v?.records.questions[0]?.mentions.length], [1, ["agreed"], 1])
    assert.deepEqual([v?.learner.contactState.state, v?.learner.contactState.source], ["opt_out", "me"])
  })
})
