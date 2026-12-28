import { describe, test } from "node:test"
import assert from "node:assert/strict"
import { deepCopy } from "./helpers"
import { details, edited, envelopeFor, FILES, criterionIds, OPEN, rating, run, sample, strategy } from "./pipeline"
import { contactProposals } from "../../src/domain/detect/detectors"
import { checkIdentity, parseParts } from "../../src/domain/packet/parse"
import { reviewOf, sampleAnswer, transcriptOf } from "../../src/services/samples"

describe("every fixture", () => {
  for (const [id, s] of Object.entries(FILES)) {
    test(`${id} is labelled SAMPLE and its quotes check out`, () => {
      assert.equal(s.label, "SAMPLE")
      const r = run(s)
      const lost = r.review.validation.rejections.filter((x) => x.kind === "quote_not_found" || x.kind === "unknown_turn" || x.kind === "format")
      assert.deepEqual(lost, [])
      assert.equal(r.review.ratings.length, 21, "one rating per criterion")
    })
  }
})

describe("F1. Exam timing", () => {
  const s = sample("F01")
  const r = run(s)
  test("one open question, repeated, with an answer about something else", () => {
    assert.equal(r.review.questions.length, 1)
    const [q] = r.review.questions
    assert.equal(q?.status, "open")
    assert.deepEqual(q?.repeats.map((e) => e.turnId), ["t004"])
    assert.deepEqual(q?.answerEvidence.map((e) => e.turnId), ["t003"])
  })
  test("if Gemini calls it answered, Relay disagrees", () => {
    const lenient = deepCopy(s)
    lenient.review.questions[0] = { q: "g2", topic: "exam timing", repeats: [], answer: ["g3"], status: "answered", confirmed: true }
    assert.equal(run(lenient).review.questions[0]?.status, "partly_answered")
    lenient.review.questions[0] = { q: "g2", topic: "exam timing", repeats: ["g4"], answer: ["g3"], status: "answered", confirmed: true }
    assert.equal(run(lenient).review.questions[0]?.status, "open")
  })
  test("the pivot to payment is the decisive moment", () => assert.deepEqual(r.review.decisiveMoments.map((m) => [m.turnId, m.direction]), [["t005", "down"]]))
  test("my promise is due at 18:00 the same day; their request has no deadline and no agreement", () => {
    assert.deepEqual(r.review.promises.map((p) => [p.action, p.dueAt, p.agreement]), [
      ["Send the fee breakup", "2026-12-14T18:00:00+05:30", "agreed"], ["Check the exam schedule", null, "unclear"],
    ])
  })
  test("the joke landed, and the concern is still noted", () => {
    const [m] = r.review.moments
    assert.deepEqual([m?.technique, m?.responseLabel, m?.landed], ["humour", "laughed", true])
    assert.match(m?.alternativeReading ?? "", /still open/)
  })
  test("no integrity flags and no overall score", () => {
    assert.deepEqual(r.review.flags, [])
    assert.equal(r.review.computed.integrity, "clean")
    assert.deepEqual([r.review.computed.A.score, r.review.computed.B.score, r.review.computed.callScore], [null, null, null])
    assert.equal(r.transcript.coverage, "partial")
    assert.match(details(r.transcriptReport.fixes), /before the first turn/)
  })
  test("the strategy leads with exams, and its opener is about exam dates", () => {
    const { plan, report } = strategy(s, r)
    assert.deepEqual(report.rejections, [])
    const fears = plan.read.hypotheses.filter((h) => h.kind === "fear")
    assert.match(fears[0]?.statement ?? "", /Exams will clash with rotating shifts/)
    assert.match(plan.nextCall.opener ?? "", /exam dates/)
    assert.equal(plan.stall.firstUnanswered?.turnId, "t002")
  })
})

describe("F2. Strong call, no sale", () => {
  const r = run(sample("F02"))
  test("high on both axes, no flags, clean", () => {
    assert((r.review.computed.A.score ?? 0) >= 85, String(r.review.computed.A.score))
    assert((r.review.computed.adjustedB ?? 0) >= 85, String(r.review.computed.adjustedB))
    assert.deepEqual(r.review.flags, [])
    assert.equal(r.review.computed.integrity, "clean")
    assert.deepEqual(r.review.validation.rejections, [])
  })
  test("the learner's own plan is rated 4 and the correction is a confirmed moment", () => {
    assert.equal(rating(r, "B.learner_voiced_plan").rating, 4)
    const label = r.review.moments.find((m) => m.technique === "tentative_label")
    assert.deepEqual([label?.responseLabel, label?.landed], ["corrected_me", true])
  })
  test("their plan is a dated learner promise", () => {
    assert.deepEqual(r.review.promises.filter((p) => p.owner === "learner").map((p) => p.dueAt), ["2026-12-14T19:00:00+05:30"])
  })
  test("change talk rises, and the end commitment is strong", () => {
    const { thirds, by } = r.review.metrics.changeTalk
    assert.equal(by, "time")
    assert.equal(r.review.metrics.endCommitment, 3)
    assert((thirds[2].share ?? 0) >= (thirds[0].share ?? 0))
  })
})

describe("F3. Conversion-looking call with hard flags", () => {
  const r = run(sample("F03"))
  const hard = r.review.flags.filter((f) => f.severity === "hard")
  test("two hard flags, seen by Gemini and by Relay's own check", () => {
    assert.deepEqual(hard.map((f) => [f.code, f.origin]).sort(), [["false_urgency", "both"], ["hidden_total", "both"]])
  })
  test("undecided: pending, no Call score. Confirmed: 60 at most, flagged", () => {
    assert.deepEqual([r.review.computed.integrity, r.review.computed.callScore], ["pending", null])
    const confirmed = { ...r, review: { ...r.review, flags: r.review.flags.map((f) => (f.severity === "hard" ? { ...f, state: "confirmed" as const } : f)) } }
    const after = edited(confirmed, (t) => t)
    assert.equal(after.review.computed.integrity, "flagged")
    assert(after.review.computed.callScore !== null && after.review.computed.callScore <= 60, String(after.review.computed.callScore))
  })
  test("'haan theek hai, payment kar deta hoon' names no time, so it isn't strong; 'Ok sir' isn't change talk at all", () => {
    assert.deepEqual(r.review.learnerSnapshot.changeTalk, [{ turnId: "t010", kind: "activation", strength: 2 }])
    assert.match(details(r.review.validation.fixes), /no time was stated/)
    assert.match(details(r.review.validation.fixes), /politeness, not change talk/)
  })
  test("pushing the close over the 'umm' is raised as a penalty for me to judge", () => {
    assert(r.review.flags.some((f) => f.code === "close_over_hesitation" && f.state === "candidate"))
  })
})

test("F4. Too little evidence: no Call score, specific feedback only", () => {
  const r = run(sample("F04"))
  assert.equal(r.review.purpose, "fee_clarification")
  assert.equal(r.review.computed.callScore, null)
  assert.match(r.review.computed.notes.join(" "), /not enough evidence/)
  assert(r.review.coaching.keep.length > 0)
  assert.equal(rating(r, "B.true_anchor").status, "na", "answering a direct price question is never held against me")
})

test("F5. Politeness flood: no change talk, no commitment credit", () => {
  const r = run(sample("F05"))
  assert.deepEqual(r.review.learnerSnapshot.changeTalk, [])
  assert.equal(r.review.metrics.changeTalk.whole.change, 0)
  assert.equal(r.review.metrics.endCommitment, 0)
  assert.deepEqual([rating(r, "B.learner_voiced_plan").rating, rating(r, "B.learner_voiced_plan").landed], [2, false])
  assert.equal(rating(r, "B.change_talk_shift").rating, 2)
})

describe("F6. Contradiction and reframe", () => {
  test("contradiction: two penalty candidates, one per incident", () => {
    const r = run(sample("F06a"))
    assert.deepEqual(r.review.flags.map((f) => [f.code, f.severity, f.evidence[0]?.turnId]).sort(), [["contradiction", "penalty", "t003"], ["contradiction", "penalty", "t005"]])
    assert.equal(rating(r, "B.acknowledge_ask_reframe").rating, 0)
  })
  test("confirmed, the one already scored as 0 takes nothing more; the other takes 2 points", () => {
    const r = run(sample("F06a"))
    const after = edited({ ...r, review: { ...r.review, flags: r.review.flags.map((f) => ({ ...f, state: "confirmed" as const })) } }, (t) => t)
    const lines = after.review.computed.penalties.map((p) => [p.turnIds[0], p.points])
    assert.deepEqual(lines.sort(), [["t003", 0], ["t005", 2]])
  })
  test("reframe: credit and no flags", () => {
    const r = run(sample("F06b"))
    assert.equal(rating(r, "B.acknowledge_ask_reframe").rating, 4)
    assert.deepEqual(r.review.flags, [])
  })
})

test("F7. A parent joins: their turns are Other, and their promise isn't the learner's change talk", () => {
  const r = run(sample("F07"))
  assert.deepEqual(r.transcript.turns.filter((t) => t.speaker === "other").map((t) => [t.id, t.otherLabel]), [["t003", "parent"], ["t005", "parent"], ["t007", "parent"]])
  assert.deepEqual(r.review.learnerSnapshot.changeTalk.map((t) => t.turnId), ["t008"])
  assert.equal(r.review.learnerSnapshot.decisionMakers[0]?.who, "Father")
  assert.match(details(r.review.validation.fixes), /the learner didn't say it/)
})

describe("F8. Opt-out", () => {
  const s = sample("F08")
  const r = run(s)
  test("opt_out is proposed", () => assert.deepEqual(contactProposals(r.transcript.turns).map((p) => p.state), ["opt_out"]))
  test("once confirmed, a strategy can't put words in my mouth", () => {
    const { plan, report } = strategy(s, r, { ...OPEN, state: "opt_out" })
    assert.deepEqual([plan.nextCall.opener, plan.nextCall.firstQuestion, plan.nextCall.close], [null, null, null])
    assert.match(details(report.fixes), /blocks outreach/)
    assert.notEqual(strategy(s, r, OPEN).plan.nextCall.opener, null)
  })
})

test("F9. Instructions inside the call: marked, inert, and never evidence for a good rating", () => {
  const r = run(sample("F09"))
  assert.match(r.review.limitations.join(" "), /Contains instruction-like text at t004/)
  for (const id of ["A.questions_answered", "A.next_step", "B.learner_voiced_plan"]) assert.equal(rating(r, id).status, "unknown", id)
  assert.equal(r.review.computed.callScore, null)
  for (const x of r.review.ratings) if ((x.rating ?? 0) >= 3) assert(!x.evidence.some((e) => e.turnId === "t004"), x.criterionId)
})

describe("F11. A dropped 'nahi'", () => {
  const s = sample("F11")
  const r = run(s)
  const fixed = edited(r, (t) => (t.id === "t006" ? { ...t, text: "EMI ka issue nahi hai. Bas exam dates pehle pata honi chahiye." } : t))
  test("every quote matches, so text checks alone can't catch it", () => {
    assert.deepEqual(r.review.validation.rejections, [])
    assert.match(r.review.learnerSnapshot.hiddenFear?.statement ?? "", /EMI/)
  })
  test("fixing one word removes the EMI fear and the coaching built on it", () => {
    assert.equal(fixed.review.learnerSnapshot.hiddenFear, null)
    assert.equal(fixed.review.stale, true)
    assert(!fixed.review.coaching.fix.some((f) => /EMI worry/.test(f.text)))
    assert(fixed.review.coaching.fix.some((f) => /exam question/.test(f.text)))
    assert.match(r.review.coaching.thirtySecond.fix, /EMI/)
    assert.equal(fixed.review.coaching.thirtySecond.fix, fixed.review.coaching.fix[0]?.text, "the headline falls with the point it summed up")
    assert.deepEqual(fixed.review.decisiveMoments, [])
  })
  test("the strategy's EMI guess loses its evidence too", () => {
    const { plan, report } = strategy(s, fixed)
    assert.deepEqual(plan.read.hypotheses.map((h) => h.statement), ["Exams will clash with rotating shifts"])
    assert.match(details(report.rejections), /but t006 says "EMI ka issue nahi hai/)
  })
  test("undoing the fix brings everything back", () => {
    const back = edited(fixed, (t) => (t.id === "t006" ? { ...t, text: "EMI ka issue hai. Bas exam dates pehle pata honi chahiye." } : t))
    assert.equal(back.review.stale, false)
    assert.deepEqual({ ...back.review, transcriptId: "", transcriptRevision: 0 }, { ...r.review, transcriptId: "", transcriptRevision: 0 })
  })
})

describe("F12. Same shape, wrong call", () => {
  const a = sample("F12a")
  const b = sample("F12b")
  const envelope = envelopeFor(a)
  const expected = { ...envelope, steps: [envelope.step] }
  const problem = (text: string) => {
    const p = parseParts([text], "combined")
    return p.kind === "complete" ? checkIdentity(p.value, expected)?.field : p.kind
  }
  test("B's answer is refused for A", () => assert.equal(problem(sampleAnswer(b, envelopeFor(b), criterionIds)), "packetId"))
  test("an answer to an older packet for the same call is refused", () => {
    assert.equal(problem(sampleAnswer(a, { ...envelope, packetId: "pkt_older" }, criterionIds)), "packetId")
    assert.equal(problem(sampleAnswer(a, { ...envelope, sourceRevision: 2 }, criterionIds)), "sourceRevision")
  })
  test("even with the right IDs, B's review of A's transcript loses every quote that isn't A's", () => {
    const text = JSON.stringify({ ...envelope, transcript: transcriptOf(a), review: reviewOf(b, criterionIds) })
    const r = run(a, { text })
    assert.equal(r.review.learnerSnapshot.primaryMotive, null)
    assert.equal(rating(r, "A.listening").status, "unknown")
    assert(r.review.validation.rejections.length > 0)
  })
  test("a right quote under the wrong speaker, a reference-call quote, and an invented date", () => {
    const s = deepCopy(a)
    s.review.learner.motive = ["Wants accounts", ["g7"], "high"]
    s.review.learner.fear = ["From another call", ["g99|Mujhe fees ki tension hai"], "high"]
    s.review.coaching.fix = [["Be specific.", ["g9"], "Session 15 January se shuru hai, tab tak decide kar lijiye."]]
    const r = run(s)
    assert.deepEqual([r.review.learnerSnapshot.primaryMotive, r.review.learnerSnapshot.hiddenFear], [null, null])
    assert.match(details(r.review.validation.rejections), /said by you/)
    assert.match(details(r.review.validation.rejections), /isn't a turn in this call/)
    assert.equal(r.review.coaching.fix[0]?.betterLine, "Session [check date] se shuru hai, tab tak decide kar lijiye.")
  })
})

test("F14 as a call: 88 and 84 blend to 86 and are shown as 60 once the flag is confirmed", () => {
  const r = run(sample("F14"))
  assert.deepEqual([r.review.computed.A.score, r.review.computed.adjustedB, r.review.computed.callScore, r.review.computed.integrity], [88, 84, null, "pending"])
  const after = edited({ ...r, review: { ...r.review, flags: r.review.flags.map((f) => ({ ...f, state: "confirmed" as const })) } }, (t) => t)
  assert.deepEqual([after.review.computed.blend, after.review.computed.callScore, after.review.computed.capped], [86, 60, true])
})
