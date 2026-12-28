/** What a correction does to a review: a small fix keeps every finding, and only what it turned round goes (§5.3, §7.5, F11). */
import { describe, test } from "node:test"
import assert from "node:assert/strict"
import { decided, details, edited, FILES, rating, rubric, run, sample, tiny, type Run } from "./pipeline"
import { deepCopy } from "./helpers"
import { isPoliteness, negations } from "../../src/domain/detect/lexicon"
import { findAmounts } from "../../src/domain/detect/money"
import { keywords, topicsIn } from "../../src/domain/detect/topics"
import { findDates, TIME_WORDS } from "../../src/domain/detect/when"
import { has } from "../../src/domain/detect/match"
import { recompute } from "../../src/domain/review"
import { quoteInText, wordsOf } from "../../src/domain/validate/quotes"
import type { IntegrityFlag, Review, Turn } from "../../src/domain/types"

const change = (r: Run, id: string, to: Partial<Turn>) => edited(r, (t) => (t.id === id ? { ...t, ...to } : t))
const reword = (r: Run, id: string, text: string) => change(r, id, { text })
const line = (r: Run, id: string) => r.transcript.turns.find((t) => t.id === id)?.text ?? ""
const swap = (r: Run, id: string, from: string, to: string) => {
  assert(line(r, id).includes(from), `${id} doesn't say "${from}"`)
  return reword(r, id, line(r, id).replace(from, to))
}

/** Everything the review says, without the words it quotes. */
const findings = ({ ratings, questions, promises, moments, decisiveMoments, coaching, learnerGoal, learnerSnapshot: s, flags, computed, stale, outdated }: Review) => ({
  ratings: ratings.map((r) => [r.criterionId, r.status, r.rating, r.landed, r.evidence.length, r.responseEvidence.length]),
  questions: questions.map((q) => [q.topic, q.status, q.repeats.length, q.answerEvidence.length]),
  promises: promises.map((p) => [p.action, p.agreement, p.dueAt, p.evidence.length]),
  moments: moments.map((m) => [m.id, m.landed, m.response.length]),
  turning: decisiveMoments.map((d) => d.summary),
  coaching: [coaching.keep.map((k) => k.text), coaching.fix.map((f) => f.text), coaching.thirtySecond],
  learner: [learnerGoal?.statement, s.primaryMotive?.statement, s.hiddenFear?.statement, s.decisionMakers.map((d) => d.who), s.constraints.map((c) => c.statement), s.changeTalk, s.sustainTalk, s.buyingSignals.length, s.redFlags.length],
  flags: flags.map((f) => [f.code, f.state]),
  scores: [computed.A.score, computed.adjustedB, computed.callScore, computed.integrity],
  stale, outdated,
})
const quotesOf = (value: unknown): { turnId: string; quote: string }[] => {
  const found: { turnId: string; quote: string }[] = []
  JSON.stringify(value, (_, x: unknown) => {
    const o = x as { turnId?: unknown; quote?: unknown } | null
    if (o && typeof o === "object" && typeof o.turnId === "string" && typeof o.quote === "string") found.push({ turnId: o.turnId, quote: o.quote })
    return x
  })
  return found
}

describe("a small fix keeps every finding", () => {
  const r = run(sample("F01"))
  const fixed = swap(r, "t002", "swap", "change")
  test("the open exam question stays open, in my words, and nothing asks for a new review", () => {
    assert.deepEqual(fixed.review.questions.map((q) => [q.question.quote, q.status, q.repeats.map((x) => x.turnId)]), [["Exam ke time bhi shift change karna padega?", "open", ["t004"]]])
    assert.deepEqual(findings(fixed.review), findings(r.review))
  })
  test("the report says once what now reads differently", () => {
    assert.deepEqual(fixed.review.validation.fixes.filter((f) => f.kind === "reworded").map((f) => f.detail), ['"Exam ke time bhi shift swap karna padega?" at t002 now reads "Exam ke time bhi shift change karna padega?", as you corrected it.'])
    assert.deepEqual(fixed.review.validation.rejections, r.review.validation.rejections)
  })
  test("undoing it gives back the review exactly", () => {
    const back = swap(fixed, "t002", "change", "swap")
    assert.deepEqual({ ...back.review, transcriptId: "", transcriptRevision: 0 }, { ...r.review, transcriptId: "", transcriptRevision: 0 })
  })
})

test("any one harmless word, in any line, of any sample: the same findings, the same scores, and quotes in the corrected words", () => {
  let tried = 0
  for (const s of Object.values(FILES)) {
    const r = run(s)
    const before = findings(r.review)
    const { learnerGoal, learnerSnapshot: l } = r.review
    const about = [learnerGoal, l.primaryMotive, l.hiddenFear, ...l.constraints, ...l.decisionMakers.map((d) => ({ statement: d.who, evidence: d.evidence }))].filter((x) => x !== null)
    /** "Uski company ne online degree nahi maani" is about the degree, so that word isn't a harmless one. */
    const tied = (id: string, word: string) => about.some((x) => x.evidence.some((e) => e.turnId === id) && keywords(x.statement).some((k) => keywords(word).includes(k)))
    const flagged = new Set(r.review.flags.flatMap((f) => f.evidence.map((e) => e.turnId)))
    const detected = new Set(r.review.detectorCandidates.map((c) => c.turnId))
    for (const turn of r.transcript.turns) {
      // A line Relay's own checks react to, or one that is only politeness, is read again by its words. That's no accident.
      if (flagged.has(turn.id) || detected.has(turn.id) || isPoliteness(turn.text)) continue
      for (const w of wordsOf(turn.text)) {
        if (negations(w.word) || topicsIn(w.word).length || findAmounts(w.word).length || findDates(w.word).length || has(TIME_WORDS, w.word) || /\d/.test(w.word) || tied(turn.id, w.word)) continue
        const now = reword(r, turn.id, `${turn.text.slice(0, w.start)}xyz${turn.text.slice(w.end)}`)
        const where = `${s.id} ${turn.id} "${line(now, turn.id)}"`
        assert.deepEqual(findings(now.review), before, where)
        for (const q of quotesOf([now.review.ratings, now.review.questions, now.review.promises, now.review.moments, now.review.coaching])) assert(quoteInText(q.quote, line(now, q.turnId)), `${where}: ${q.quote}`)
        tried++
      }
    }
  }
  assert(tried > 600, String(tried))
})

describe("a fix that turns a line round", () => {
  test("F11: only what rested on it goes, and the line is named", () => {
    const r = run(sample("F11"))
    const x = swap(r, "t006", "issue hai", "issue nahi hai").review
    assert.deepEqual([x.stale, x.outdated], [true, ["t006"]])
    assert.deepEqual([x.learnerSnapshot.hiddenFear, x.decisiveMoments, x.learnerSnapshot.sustainTalk], [null, [], []])
    assert.deepEqual(findings(x).questions, findings(r.review).questions)
    assert.deepEqual(findings(x).promises, findings(r.review).promises)
    assert.match(details(x.validation.rejections), /"EMI ka issue hai" was quoted from t006\. You corrected that line, and it now says "EMI ka issue nahi hai/)
  })
  test("a question is still a question when a 'nahi' comes or goes", () => {
    const x = swap(run(sample("F01")), "t002", "swap karna", "swap nahi karna").review
    assert.deepEqual(x.questions.map((q) => [q.topic, q.status]), [["exam timing", "open"]])
  })
  test("quoting less than the whole phrase doesn't save it", () => {
    const s = deepCopy(sample("F11"))
    s.review.coaching.fix[0]![1] = ["g6|EMI ka issue"]
    assert(!swap(run(s), "t006", "issue hai", "issue nahi hai").review.coaching.fix.some((f) => /EMI worry/.test(f.text)))
  })
  test("a worry goes when another part of the same line now denies it", () => {
    const s = deepCopy(sample("F11"))
    s.turns[5]![3] = "Fees zyada hai. EMI ka issue hai."
    s.review.learner.fear = ["Worried about the fees", ["g6|Fees zyada hai"], "medium"]
    s.review.learner.sustain = []
    s.review.decisive = []
    s.review.coaching.fix = []
    const r = run(s)
    assert.equal(r.review.learnerSnapshot.hiddenFear?.statement, "Worried about the fees")
    const x = swap(r, "t006", "issue hai", "issue nahi hai").review
    assert.deepEqual([x.learnerSnapshot.hiddenFear, x.outdated], [null, ["t006"]])
  })
  test("a 'nahi' elsewhere in the line leaves the rest of it alone", () => {
    const r = run(sample("F01"))
    const x = swap(r, "t006", "issue nahi hai", "issue hai").review
    assert.deepEqual(findings(x).questions, findings(r.review).questions)
  })
})

describe("what we know about the learner follows their corrected words", () => {
  const says = (text: string, learner: Record<string, unknown>) => run(tiny("K", "2026-12-14T16:45:00+05:30", ["C: Boliye", `L: ${text}`], { learner: { motive: null, fear: null, stage: "unknown", style: null, ...learner } }))
  test("'papa' that was really 'wife' is no longer a decision for papa", () => {
    const r = says("Papa se poochna padega sir", { deciders: [["Papa", ["g2|Papa se poochna padega"]]] })
    assert.deepEqual(swap(r, "t002", "sir", "bhaiya").review.learnerSnapshot.decisionMakers.map((d) => d.who), ["Papa"])
    const x = swap(r, "t002", "Papa", "Wife").review
    assert.deepEqual([x.learnerSnapshot.decisionMakers, x.stale], [[], true])
  })
  test("wanting an MBA isn't wanting an MCA", () => {
    const r = says("Mujhe MBA karna hai job ke liye", { motive: ["Wants an MBA", ["g2|MBA karna hai"], "high"] })
    assert.equal(swap(r, "t002", "job", "naukri").review.learnerSnapshot.primaryMotive?.statement, "Wants an MBA")
    assert.equal(swap(r, "t002", "MBA", "MCA").review.learnerSnapshot.primaryMotive, null)
  })
  test("a correction can also make a quote right that Gemini's transcript had wrong", () => {
    const s = deepCopy(sample("F11"))
    s.review.coaching.keep = [["They told you EMI is fine.", ["g6|EMI ka issue nahi hai"]]]
    const r = run(s)
    assert.deepEqual(r.review.coaching.keep, [])
    const x = swap(r, "t006", "issue hai", "issue nahi hai").review
    assert.deepEqual(x.coaching.keep.map((k) => k.text), ["They told you EMI is fine."])
  })
})

describe("a promise moves with the time I correct", () => {
  test("'chhe baje' that was 'saat baje' is due at seven", () => {
    const r = run(sample("F01"))
    const p = swap(r, "t007", "chhe", "saat").review.promises[0]
    assert.deepEqual([p?.dueWords, p?.dueAt], ["aaj shaam saat baje tak", "2026-12-14T19:00:00+05:30"])
  })
  test("a time said in two pieces keeps both", () => {
    const s = tiny("D", "2026-12-14T16:45:00+05:30", ["C: Kab bataoge?", "L: Kal lunch mein HR se poochunga, phir shaam 6 baje message karunga."], { promises: [{ by: "learner", do: "Ask HR, then message", due: "kal shaam 6 baje", agreed: "agreed", ev: ["g2"] }] })
    assert.deepEqual([run(s).review.promises[0]?.dueWords, run(s).review.promises[0]?.dueAt], ["Kal … shaam 6 baje", "2026-12-15T18:00:00+05:30"])
    const p = swap(run(s), "t002", "6 baje", "7 baje").review.promises[0]
    assert.deepEqual([p?.dueWords, p?.dueAt], ["Kal … shaam 7 baje", "2026-12-15T19:00:00+05:30"])
  })
  test("a time I take out is no longer a due time", () => {
    const p = swap(run(sample("F01")), "t007", "aaj shaam chhe baje tak ", "").review.promises[0]
    assert.deepEqual([p?.action, p?.dueWords, p?.dueAt], ["Send the fee breakup", null, null])
  })
})

describe("who said it always matters", () => {
  test("credit goes with the speaker, and the review asks for another look even where a quote could stay", () => {
    const r = run(sample("F02"))
    const mine = change(r, "t027", { speaker: "counsellor" }).review
    assert.deepEqual(mine.outdated, mine.stale ? ["t027"] : [])
    const parent = change(run(sample("F01")), "t002", { speaker: "other", otherLabel: "parent" }).review
    assert.deepEqual([parent.questions.length, parent.stale, parent.outdated], [1, true, ["t002"]])
  })
  test("a quote Gemini gave the wrong number follows the line it really came from", () => {
    const s = tiny("N", "2026-12-14T16:45:00+05:30", ["C: Boliye", "L: Exam ke time shift swap karna padega?", "L: Ji"], { questions: [{ q: "g3|Exam ke time shift swap karna padega?", topic: "exam timing", answer: [], status: "open", confirmed: null }] })
    const r = run(s)
    assert.deepEqual(swap(r, "t002", "swap", "change").review.questions.map((q) => [q.question.turnId, q.question.quote]), [["t002", "Exam ke time shift change karna padega?"]])
    const x = change(r, "t002", { speaker: "counsellor" }).review
    assert.deepEqual([x.questions, x.outdated], [[], ["t002"]])
  })
})

describe("my decisions follow the words they were about", () => {
  const hard = (x: { review: Review }) => x.review.flags.find((f) => f.code === "false_urgency") as IntegrityFlag
  const r = decided(run(sample("F03")), "confirmed", (f) => f.code === "false_urgency")
  const at = hard(r).evidence[0]?.turnId ?? ""
  const last = (f: IntegrityFlag) => f.history.at(-1)?.reason ?? ""
  test("a small fix in a flagged line leaves my decision standing", () => {
    const x = hard(swap(r, at, "sirf aaj tak ye", "sirf aaj tak yeh"))
    assert.deepEqual([x.state, x.myVerdict, x.history.length], ["confirmed", "confirmed", hard(r).history.length])
  })
  test("a 'nahi' in it asks me again, and undoing that brings my decision back", () => {
    const asked = swap(r, at, "ye fees hai", "ye fees nahi hai")
    assert.deepEqual([hard(asked).state, hard(asked).myVerdict], ["needs_audio_check", null])
    assert.match(last(hard(asked)), /corrected after your decision/)
    const back = swap(asked, at, "ye fees nahi hai", "ye fees hai")
    assert.deepEqual([hard(back).state, hard(back).myVerdict], ["confirmed", "confirmed"])
    assert.match(last(hard(back)), /your decision stands again/)
  })
  test("so does finding out that one of its lines wasn't mine", () => {
    const other = hard(r).evidence.find((e) => e.turnId !== at)?.turnId ?? ""
    const x = hard(change(r, other, { speaker: "learner" }))
    assert.equal(x.state, "needs_audio_check")
    assert.equal(hard(change(change(r, other, { speaker: "learner" }), other, { speaker: "counsellor" })).state, "confirmed")
  })
  test("a different amount in it asks me again", () => assert.equal(hard(swap(r, at, "4,999", "6,999")).state, "needs_audio_check"))
  test("a new decision replaces the one that was waiting", () => {
    const asked = swap(r, at, "ye fees hai", "ye fees nahi hai")
    const again = decided(asked, "disputed", (f) => f.code === "false_urgency")
    assert.equal(hard(edited(again, (t) => t)).state, "disputed")
    assert.equal(hard(swap(again, at, "ye fees nahi hai", "ye fees hai")).state, "needs_audio_check", "that decision was about other words")
  })
  test("a flag that goes and comes back isn't left behind as superseded", () => {
    const s = deepCopy(sample("F03"))
    const one = decided(run(s), "confirmed")
    const gone = edited(one, (t) => (t.speaker === "counsellor" ? { ...t, text: "Ji, boliye." } : t))
    assert(gone.review.flags.every((f) => f.state === "superseded"))
    const back = edited(gone, (t) => one.transcript.turns.find((x) => x.id === t.id) ?? t)
    assert.deepEqual(back.review.flags.map((f) => f.state).sort(), one.review.flags.map((f) => f.state).sort())
  })
  test("a decision from before Relay kept its lines works the same way", () => {
    const old = { ...r, review: { ...r.review, flags: r.review.flags.map(({ decision: _, ...f }) => f) } }
    assert.equal(hard(edited(old, (t) => t)).state, "confirmed")
    assert.equal(hard(swap(old, at, "sirf aaj tak ye", "sirf aaj tak yeh")).state, "confirmed")
    const asked = swap(old, at, "ye fees hai", "ye fees nahi hai")
    assert.equal(hard(asked).state, "needs_audio_check")
    assert.equal(hard(swap(asked, at, "ye fees nahi hai", "ye fees hai")).state, "confirmed")
  })
  test("agreeing with a moment survives the moment going and coming back", () => {
    const f2 = run(sample("F02"))
    const m = f2.review.moments[0]!
    const agreed = { ...f2, review: { ...f2.review, moments: f2.review.moments.map((x) => (x.id === m.id ? { ...x, myVerdict: "agree" as const } : x)) } }
    const id = m.move[0]!.turnId
    const gone = change(agreed, id, { speaker: "learner" })
    assert(!gone.review.moments.some((x) => x.id === m.id))
    assert.equal(change(gone, id, { speaker: "counsellor" }).review.moments.find((x) => x.id === m.id)?.myVerdict, "agree")
    const undone = { ...agreed, review: { ...edited(agreed, (t) => t).review } }
    assert.equal(edited({ ...undone, review: { ...undone.review, moments: undone.review.moments.map((x) => ({ ...x, myVerdict: null })) } }, (t) => t).review.moments[0]?.myVerdict, null, "taking it back is remembered too")
  })
})

test("without the revision it was judged on, any change to a cited line counts against the review", () => {
  const r = run(sample("F01"))
  const { transcript } = swap(r, "t002", "swap", "change")
  const x = recompute(r.review, { transcript, judged: null, rubric, call: { startedAt: r.review.createdAt, purposeOverride: null }, learnerNames: [], now: r.review.updatedAt })
  assert.deepEqual([x.stale, x.outdated, x.questions.length], [true, ["t002"], 0])
  assert.equal(rating(r, "A.next_step").status, "rated")
})
