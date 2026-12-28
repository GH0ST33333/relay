import { describe, test } from "node:test"
import assert from "node:assert/strict"
import { deepCopy } from "./helpers"
import { edited, evidenceOf, learnerRecord, NOTHING, OPEN, planRecord, project, run, sample, tiny } from "./pipeline"
import { buildBrief } from "../../src/domain/learner/brief"
import { topHypotheses } from "../../src/domain/learner/hypotheses"
import { findStall, outcomeGroup } from "../../src/domain/learner/stall"
import { promiseStateNow } from "../../src/domain/state"
import { verificationQueue } from "../../src/domain/validate/queue"
import { fingerprint } from "../../src/domain/review"
import { SCHEMA_VERSION, type ContactState, type LeadStage, type OutcomeEvent, type TurnCheck } from "../../src/domain/types"

const at = (iso: string) => Date.parse(iso)
const close = (actual: number | undefined, expected: number) => assert(Math.abs((actual ?? NaN) - expected) < 1e-9, `${actual} is not ${expected}`)

describe("F10. Two calls", () => {
  const first = evidenceOf(sample("F10a"))
  const second = evidenceOf(sample("F10b"))
  const after = project([second, first])
  test("the fee breakup is done, on the learner's own word", () => {
    const p = after.promises.find((x) => x.action === "Send the fee breakup")
    assert.equal(p?.state, "done")
    assert.deepEqual(p?.completion?.evidence, { callId: "cal_F10b", turnId: "t002" })
    assert.equal(p?.dueAt, "2026-12-16T11:00:00+05:30")
  })
  test("the exam question is one question, still open, mentioned in both calls", () => {
    assert.deepEqual(after.questions.map((q) => [q.topic, q.status, q.mentions.map((m) => m.callId)]), [["exam timing", "open", ["cal_F10a", "cal_F10b"]]])
  })
  test("it comes first in the brief, and the new promise is what I owe", () => {
    const brief = buildBrief({ learner: learnerRecord(), calls: [first, second], records: after, now: at("2026-12-18T16:00:00+05:30") })
    assert.equal(brief.open[0]?.text, "exam timing")
    assert.match(brief.open[0]?.note ?? "", /Asked in 2 calls/)
    assert.deepEqual(brief.iOwe.map((p) => p.text), ["Confirm the exam dates"])
    assert.equal(brief.ask?.text, "Night shift kis din off rehti hai?")
  })
  test("after one call only, nothing is claimed as done", () => {
    assert.deepEqual(project([first]).promises.map((p) => p.state), ["agreed"])
  })
  test("running it again changes nothing", () => assert.deepEqual(project([first, second], after), after))
})

describe("questions (§10.2)", () => {
  const asked = (id: string, day: string, status: string, answer: string[] = []) =>
    evidenceOf(tiny(id, `2026-12-${day}T10:00:00+05:30`, ["C: Boliye", "L: Exam kab hote hain sir?", "C: Exam June mein hote hain"], { questions: [{ q: "g2", topic: "exam timing", answer, status, confirmed: null }] }))
  test("answered closes it, and asking again reopens it", () => {
    const [a, b, c] = [asked("Q1", "01", "open"), asked("Q2", "05", "answered", ["g3"]), asked("Q3", "09", "open")]
    assert.equal(project([a]).questions[0]?.status, "open")
    const two = project([a, b]).questions[0]
    assert.deepEqual([two?.status, two?.resolvedIn], ["answered", { callId: "cal_Q2", turnId: "t003" }])
    const three = project([a, b, c]).questions
    assert.deepEqual([three.length, three[0]?.status, three[0]?.resolvedIn, three[0]?.mentions.length], [1, "open", null, 3])
  })
  test("my word about a question survives a rebuild", () => {
    const calls = [asked("Q1", "01", "open")]
    const before = project(calls)
    const mine = { ...before, questions: before.questions.map((q) => ({ ...q, myOverride: "answered" as const })) }
    assert.equal(project(calls, mine).questions[0]?.myOverride, "answered")
  })
  test("one that could match two earlier questions is asked about, not guessed; my answer sticks", () => {
    const a = evidenceOf(tiny("Q1", "2026-12-01T10:00:00+05:30", ["L: Exam fees kitni hai?", "L: Exam centre kahan hai?"], { questions: [{ q: "g1", topic: "exam fees", answer: [], status: "open", confirmed: null }, { q: "g2", topic: "exam centre", answer: [], status: "open", confirmed: null }] }))
    const b = evidenceOf(tiny("Q2", "2026-12-05T10:00:00+05:30", ["L: Exam ka kya hua?"], { questions: [{ q: "g1", topic: "exam", answer: [], status: "open", confirmed: null }] }))
    const r = project([a, b])
    assert.equal(r.questions.length, 3)
    assert.equal(r.unsure[0]?.couldBe.length, 2)
    const chosen = { ...r, questions: r.questions.map((q) => (q.id === r.unsure[0]?.questionId ? { ...q, mergedInto: r.unsure[0]?.couldBe[0] ?? null } : q)) }
    const again = project([a, b], chosen)
    assert.deepEqual(again.unsure, [])
    assert.equal(again.questions.filter((q) => !q.mergedInto).length, 2)
    assert.deepEqual(project([a, b], again), again)
  })
})

describe("promises (§10.4)", () => {
  test("due 18:00 on a 16:45 call; agreed at 18:00, overdue at 18:01", () => {
    const p = project([evidenceOf(sample("F01"))]).promises[0]
    assert(p)
    assert.equal(p.dueAt, "2026-12-14T18:00:00+05:30")
    assert.equal(promiseStateNow(p, at("2026-12-14T18:00:00+05:30")), "agreed")
    assert.equal(promiseStateNow(p, at("2026-12-14T18:01:00+05:30")), "overdue")
    assert.equal(promiseStateNow({ ...p, myState: "done" }, at("2026-12-15T18:01:00+05:30")), "done")
  })
  test("a request I never took on is kept apart from what I owe", () => {
    const calls = [evidenceOf(sample("F01"))]
    const brief = buildBrief({ learner: learnerRecord(), calls, records: project(calls), now: at("2026-12-14T19:00:00+05:30") })
    assert.deepEqual([brief.iOwe.map((l) => l.text), brief.asked.map((l) => l.text)], [["Send the fee breakup"], ["Check the exam schedule"]])
    assert.match(brief.iOwe[0]?.note ?? "", /Nothing shows it's done/)
  })
  test("'nahi mila' is not 'mila', and something else arriving doesn't count", () => {
    const a = evidenceOf(sample("F10a"))
    const later = (line: string) => project([a, evidenceOf(tiny("L", "2026-12-18T10:00:00+05:30", ["C: Fee breakup mila?", `L: ${line}`]))]).promises[0]?.state
    assert.equal(later("Nahi sir, fee breakup nahi mila"), "agreed")
    assert.equal(later("Brochure mil gaya"), "agreed")
    assert.equal(later("Haan mil gaya"), "done", "a bare yes answers what I just asked")
  })
})

describe("hypotheses (§10.3)", () => {
  const feeFear = (id: string, day: string, conf: "high" | "medium" | "low" = "medium", line = "Fees ki tension hai mujhe thodi") =>
    evidenceOf(tiny(id, `2026-12-${day}T10:00:00+05:30`, ["C: Boliye", `L: ${line}`], { learner: { motive: null, fear: ["Worried about fees", ["g2"], conf], stage: "unknown", style: null } }))
  const only = (calls: Parameters<typeof project>[0], existing = NOTHING) => project(calls, existing).hypotheses[0]

  test("starting points: high 0.7, medium 0.5, low 0.3, and a strategist's own number", () => {
    close(only([feeFear("A", "01", "high")])?.confidence, 0.7)
    close(only([feeFear("A", "01")])?.confidence, 0.5)
    assert.deepEqual([only([feeFear("A", "01", "low")])?.status, only([feeFear("A", "01")])?.status], ["candidate", "supported"])
    close(project([evidenceOf(sample("F10b"))]).hypotheses.find((h) => h.kind === "fear")?.confidence, 0.65)
  })
  test("support from a new call: c + (1 − c) × 0.3. The same call twice counts once", () => {
    close(only([feeFear("A", "01"), feeFear("B", "02")])?.confidence, 0.5 + 0.5 * 0.3)
    close(only([feeFear("A", "01"), feeFear("B", "02"), feeFear("C", "03")])?.confidence, 0.65 + 0.35 * 0.3)
    const calls = [feeFear("A", "01"), feeFear("B", "02")]
    close(only(calls, project(calls))?.confidence, 0.65)
  })
  const no = (day = "05") => evidenceOf(tiny(`N${day}`, `2026-12-${day}T10:00:00+05:30`, ["C: Fees dekhein?", "L: Fees ka issue nahi hai"]))
  test("contradiction: c × 0.4, contradicted under 0.2, retired after another call with no support", () => {
    const once = only([feeFear("A", "01", "high"), no()])
    close(once?.confidence, 0.28)
    assert.equal(once?.status, "candidate")
    assert.deepEqual(once?.evidence.map((e) => e.direction), ["supports", "contradicts"])
    const low = only([feeFear("A", "01", "low"), no()])
    close(low?.confidence, 0.12)
    assert.equal(low?.status, "contradicted")
    const quiet = evidenceOf(tiny("Z", "2026-12-09T10:00:00+05:30", ["C: Namaste", "L: Haan ji"]))
    assert.equal(only([feeFear("A", "01", "low"), no(), quiet])?.status, "retired")
  })
  test("'haan, wahi dar hai' and 'mujhe time ka dar hai' confirm: at least 0.9", () => {
    const yes = evidenceOf(tiny("Y", "2026-12-01T10:00:00+05:30", ["C: Lagta hai fees ki chinta hai?", "L: Haan, wahi dar hai"], { learner: { motive: null, fear: ["Worried about fees", ["g2"], "low"], stage: "unknown", style: null } }))
    assert.deepEqual([only([yes])?.status, only([yes])?.confidence, only([yes])?.confirmedBy], ["confirmed", 0.9, "learner_words"])
    const time = project([evidenceOf(sample("F02"))]).hypotheses.find((h) => h.kind === "fear")
    assert.equal(time?.status, "confirmed")
  })
  test("my action wins, and survives a rebuild", () => {
    const calls = [feeFear("A", "01"), feeFear("B", "02")]
    const before = project(calls)
    const mark = (status: "confirmed" | "retired") => ({ ...before, hypotheses: before.hypotheses.map((h) => ({ ...h, mine: { status, statement: null } })) })
    assert.equal(only(calls, mark("retired"))?.status, "retired")
    assert.deepEqual([only(calls, mark("confirmed"))?.status, only(calls, mark("confirmed"))?.confirmedBy], ["confirmed", "me"])
  })
  test("my mark stays on the guess I put it on when a fix removes the one beside it", () => {
    const s = sample("F11")
    const r = run(s)
    const reword = (text: string) => evidenceOf(s, edited(r, (t) => (t.id === "t006" ? { ...t, text } : t)), r)
    const mark = (records: typeof NOTHING) => ({ ...records, hypotheses: records.hypotheses.map((h) => (/comfortably afford/.test(h.statement) ? { ...h, mine: { status: "retired" as const, statement: null } } : h)) })
    const statuses = (records: typeof NOTHING) => records.hypotheses.filter((h) => /EMI/.test(h.statement)).map((h) => [h.statement, h.status, h.mine?.status ?? null]).sort()
    const both = mark(project([evidenceOf(s, r)]))
    // The review drops its guess, because the words it quoted changed. The strategy's own guess stands.
    const after = project([reword("EMI ka problem hai. Bas exam dates pehle pata honi chahiye.")], both)
    assert.deepEqual(statuses(after), [["Can't comfortably afford the EMI", "retired", "retired"], ["Worried about affording the EMI", "retired", null]])
    assert.deepEqual(project([evidenceOf(s, r)], after).hypotheses.map((h) => h.id).sort(), both.hypotheses.map((h) => h.id).sort())
  })
  test("and when a new review adds another guess about the same thing", () => {
    const s = sample("F11")
    const alone = deepCopy(s)
    alone.review.learner.fear = null
    const first = project([evidenceOf(alone)])
    const mine = { ...first, hypotheses: first.hypotheses.map((h) => (/comfortably afford/.test(h.statement) ? { ...h, mine: { status: "retired" as const, statement: null } } : h)) }
    const now = project([evidenceOf(s)], mine).hypotheses.filter((h) => /EMI/.test(h.statement)).map((h) => [h.statement, h.mine?.status ?? null]).sort()
    assert.deepEqual(now, [["Can't comfortably afford the EMI", "retired"], ["Worried about affording the EMI", null]])
  })
  test("and when the call it first came from no longer says it", () => {
    const calls = [feeFear("A", "01"), feeFear("B", "02")]
    const marked = project(calls)
    const mine = { ...marked, hypotheses: marked.hypotheses.map((h) => ({ ...h, mine: { status: "retired" as const, statement: null } })) }
    const quiet = evidenceOf(tiny("A", "2026-12-01T10:00:00+05:30", ["C: Boliye", "L: Haan ji"]))
    assert.deepEqual(project([quiet, feeFear("B", "02")], mine).hypotheses.map((h) => [h.id, h.status]), [[marked.hypotheses[0]?.id, "retired"]])
  })
  test("a line that now says the opposite doesn't take another call's line with the same number", () => {
    const calm = (id: string, day: string, line: string) => evidenceOf(tiny(id, `2026-12-${day}T10:00:00+05:30`, ["C: Boliye", `L: ${line}`]))
    const said = "Fees ki tension hai mujhe thodi"
    const [guess] = project([feeFear("A", "01"), feeFear("B", "02")]).hypotheses
    assert(guess)
    const [after] = project([calm("A", "01", "Fees ki tension nahi hai mujhe"), calm("B", "02", said)], { ...NOTHING, hypotheses: [{ ...guess, status: "contradicted" }] }).hypotheses
    assert.deepEqual(after?.evidence.map((e) => [e.callId, e.direction]), [["cal_B", "supports"], ["cal_A", "contradicts"]])
  })
  test("F1: an EMI fear from an earlier call is contradicted by t06", () => {
    const h = project([feeFear("A", "01", "low", "EMI ki tension hai mujhe thodi"), evidenceOf(sample("F01"))]).hypotheses.find((x) => x.statement === "Worried about fees")
    assert.equal(h?.status, "contradicted")
    assert(h?.evidence.some((e) => e.callId === "cal_F01" && e.turnId === "t006" && e.direction === "contradicts"))
  })
  test("F1: the top fear is exams against rotating shifts", () => {
    assert.match(topHypotheses(project([evidenceOf(sample("F01"))]).hypotheses, "fear")[0]?.statement ?? "", /Exams will clash/)
  })
  test("quoting 'EMI ka issue' without its 'nahi' is not support", () => {
    const s = deepCopy(sample("F01"))
    s.review.learner.fear = ["Can't afford the EMI", ["g6|EMI ka issue"], "high"]
    const r = run(s)
    assert.equal(r.review.learnerSnapshot.hiddenFear, null)
    assert.match(r.review.validation.rejections.map((x) => x.detail).join(), /says the opposite/)
  })
})

describe("F11. The advice changes when one word is fixed", () => {
  const s = sample("F11")
  const r = run(s)
  const before = project([evidenceOf(s, r)])
  const fixed = edited(r, (t) => (t.id === "t006" ? { ...t, text: "EMI ka issue nahi hai. Bas exam dates pehle pata honi chahiye." } : t))
  const calls = [evidenceOf(s, fixed, r)]
  const after = project(calls, before)
  test("t06 is in the queue although the transcript has no 'nahi' in it", () => {
    const item = verificationQueue(r.transcript, r.review, []).find((i) => i.turnId === "t006")
    assert(item?.reasons.includes("meaning_could_flip"))
  })
  test("before: the brief leads with EMI. After: contradicted, and the EMI advice is gone", () => {
    const show = (records: typeof before, c = [evidenceOf(s, r)]) => buildBrief({ learner: learnerRecord(), calls: c, records, now: at("2026-12-16T19:00:00+05:30") })
    assert.match(show(before).ask?.text ?? "", /Monthly/)
    const emi = after.hypotheses.find((h) => /EMI/.test(h.statement))
    assert.equal(emi?.status, "contradicted")
    const brief = show(after, calls)
    assert.equal(brief.ask, null)
    assert.match(brief.avoid.map((a) => a.text).join(), /Dwelling on fees/)
    assert(!brief.read.some((l) => /EMI|afford/i.test(l.text)))
    assert(brief.read.some((l) => /Exams will clash/.test(l.text)), "the exam guess still has its quotes")
  })
  test("any other small fix leaves the brief as it was, and the guess in my words", () => {
    const reworded = edited(r, (t) => (t.id === "t006" ? { ...t, text: "EMI ka problem hai. Bas exam dates pehle pata honi chahiye." } : t))
    const c = [evidenceOf(s, reworded, r)]
    const records = project(c, before)
    const brief = buildBrief({ learner: learnerRecord(), calls: c, records, now: at("2026-12-16T19:00:00+05:30") })
    assert.match(brief.ask?.text ?? "", /Monthly/)
    assert.match(brief.opener?.text ?? "", /EMI/)
    assert.deepEqual(records.hypotheses.find((h) => /comfortably afford/.test(h.statement))?.evidence.map((e) => e.quote), ["EMI ka problem hai"])
  })
  test("running it again doesn't shrink the number twice, and undoing the fix restores everything", () => {
    assert.deepEqual(project(calls, after), after)
    assert.deepEqual(project([evidenceOf(s, r)], after), before)
  })
})

describe("listen-again queue (§7.5)", () => {
  test("at most 8, hard flags first, and checked lines drop out until they change", () => {
    const r = run(sample("F02"))
    assert(verificationQueue(r.transcript, r.review, []).length <= 8)
    const f3 = run(sample("F03"))
    const queue = verificationQueue(f3.transcript, f3.review, [])
    assert(queue[0]?.reasons.includes("hard_flag"))
    const turn = f3.transcript.turns.find((t) => t.id === queue[0]?.turnId)
    assert(turn)
    const check: TurnCheck = { id: "chk", callId: "c", turnId: turn.id, fingerprint: fingerprint(turn), result: "confirmed", how: "audio", createdAt: "", updatedAt: "", schemaVersion: SCHEMA_VERSION }
    assert(!verificationQueue(f3.transcript, f3.review, [check]).some((i) => i.turnId === turn.id))
    const changed = { ...f3.transcript, turns: f3.transcript.turns.map((t) => (t.id === turn.id ? { ...t, text: `${t.text} sir` } : t)) }
    assert(verificationQueue(changed, f3.review, [check]).some((i) => i.turnId === turn.id))
  })
  test("amounts don't crowd out everything else", () => {
    const kinds = new Set(verificationQueue(run(sample("F02")).transcript, null, []).flatMap((i) => i.reasons))
    for (const k of ["meaning_could_flip", "amount", "promise"] as const) assert(kinds.has(k), k)
  })
})

describe("F8 and F15. Contact state comes first", () => {
  const calls = [evidenceOf(sample("F10a")), evidenceOf(sample("F10b"))]
  const records = project(calls)
  const show = (contact: Partial<ContactState>, now = "2026-12-20T10:00:00+05:30") => buildBrief({ learner: { contactState: { ...OPEN, since: "2026-12-18T12:16:00+05:30", source: { callId: "cal_F10b", turnId: "t004" }, ...contact } }, calls, records, now: at(now) })
  test("opt-out: only the state, its date and source, and private checks", () => {
    const b = show({ state: "opt_out" })
    assert.match(b.blocked?.detail ?? "", /18 Dec/)
    assert.deepEqual(b.blocked?.from, { callId: "cal_F10b", turnId: "t004" })
    assert.deepEqual([b.ask, b.opener, b.iOwe, b.open, b.read], [null, null, [], [], []])
    assert.deepEqual(b.verify, ["Find out, for yourself: exam timing"])
  })
  test("pause: blocked until a date I set, and Relay never suggests one", () => {
    assert(show({ state: "pause" }).blocked)
    assert.match(show({ state: "pause" }).blocked?.detail ?? "", /Set a date yourself/)
    assert(show({ state: "pause", resumeAt: "2026-12-25T00:00:00+05:30" }).blocked)
    assert.equal(show({ state: "pause", resumeAt: "2026-12-19T00:00:00+05:30" }).blocked, null)
  })
  test("they'll call: the picture stays, the callback line goes", () => {
    const b = show({ state: "learner_initiative" })
    assert.deepEqual([b.blocked, b.ask, b.opener], [null, null, null])
    assert.match(b.limit ?? "", /don't call back/)
    assert(b.open.length > 0)
  })
  test("one channel: said out loud, everything else stays", () => {
    const b = show({ state: "channel_only", channel: "WhatsApp" })
    assert.match(b.limit ?? "", /Only WhatsApp/)
    assert(b.ask)
  })
  test("a strategy pasted later can't override any of it", () => {
    const s = sample("F10b")
    for (const state of ["opt_out", "pause"] as const) assert.equal(planRecord(s, run(s), { ...OPEN, state }).nextCall.opener, null)
  })
})

describe("outcomes and stalls (§5.12, §10.5)", () => {
  const event = (stage: LeadStage, day: string, reason: string | null = null): OutcomeEvent => ({ id: `out_${stage}`, learnerId: "lrn_1", stage, at: `2026-12-${day}T10:00:00+05:30`, source: "me", reason, reasonSource: reason ? "learner_said" : null, createdAt: "", updatedAt: "", schemaVersion: SCHEMA_VERSION })
  const now = at("2026-12-28T10:00:00+05:30")
  test("groups", () => {
    const last = "2026-12-10T10:00:00+05:30"
    assert.equal(outcomeGroup([event("warm", "11"), event("payment", "12"), event("ni", "20")], last, now), "converted")
    assert.equal(outcomeGroup([event("ni", "12")], last, now), "lost")
    assert.equal(outcomeGroup([event("follow_up_ni", "12")], last, now), "excluded")
    assert.equal(outcomeGroup([], last, now), "open")
    assert.equal(outcomeGroup([], "2026-11-10T10:00:00+05:30", now), "lost")
  })
  const stall = (id: string, outcomes: OutcomeEvent[], when = now) => {
    const calls = [evidenceOf(sample(id))]
    const r = project(calls)
    return findStall({ calls, questions: r.questions, promises: r.promises, outcomes, now: when })
  }
  test("F1 gone quiet: the open question and what I owe are named", () => {
    const s = stall("F01", [])
    assert.equal(s?.label, "within_my_control")
    assert.match(s?.verdict ?? "", /"Exam ke time bhi shift swap karna padega\?" is still open/)
    assert.equal(s?.firstUnanswered?.turnId, "t002")
    assert.equal(stall("F01", [], at("2026-12-16T10:00:00+05:30")), null, "two days isn't a stall")
  })
  test("F2 lost to a job change, with my promises kept: no counselling miss", () => {
    const calls = [evidenceOf(sample("F02"))]
    const r = project(calls)
    const kept = r.promises.map((p) => ({ ...p, myState: "done" as const }))
    const s = findStall({ calls, questions: r.questions, promises: kept, outcomes: [event("ni", "20", "Changed jobs")], now })
    assert.deepEqual([s?.label, s?.verdict, s?.alternative], ["external", "No counselling miss found.", "Changed jobs"])
  })
  test("an outcome never changes a score (§11.6)", () => {
    const a = run(sample("F02")).review.computed
    stall("F02", [event("ni", "20")])
    assert.deepEqual(run(sample("F02")).review.computed, a)
  })
})
