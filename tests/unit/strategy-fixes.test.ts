/** What a correction does to a strategy that quotes the line (§7.5, F11, and my decision that a small fix leaves it standing). */
import { describe, test } from "node:test"
import assert from "node:assert/strict"
import { edited, evidenceOf, FILES, planRecord, run, sample, type Run } from "./pipeline"
import { deepCopy } from "./helpers"
import { negations } from "../../src/domain/detect/lexicon"
import { topicsIn } from "../../src/domain/detect/topics"
import { citedLines, standingStrategy, type Strategy } from "../../src/domain/strategy"
import { quoteInText, wordsOf } from "../../src/domain/validate/quotes"
import type { Turn } from "../../src/domain/types"
import type { Sample } from "../../src/services/samples"

const reword = (r: Run, id: string, text: string) => edited(r, (t) => (t.id === id ? { ...t, text } : t))
const after = (s: Sample, change: (r: Run) => Run, r = run(s)) => standingStrategy(planRecord(s, r), r.transcript, change(r).transcript)
const untouched = (s: Sample, r = run(s)) => standingStrategy(planRecord(s, r), r.transcript, r.transcript)
const line = (r: Run, id: string) => r.transcript.turns.find((t) => t.id === id)?.text ?? ""
const parts = (s: Strategy) => s.setAside.map((x) => x.part)
const guesses = (s: Strategy) => s.read.hypotheses.map((h) => h.statement)
const quotesOf = ({ read, leverage, stall, sayDifferently }: Strategy) => [
  ...read.hypotheses.flatMap((h) => [...h.evidence, ...h.contrary]), ...leverage.costOfWaitingInTheirWords, ...[stall.lastTwoWay, stall.lastClearRequest, stall.firstUnanswered].filter((e) => e !== null), ...sayDifferently.map((x) => ({ turnId: x.turnId, quote: x.mine })),
]
const NAHI = "EMI ka issue nahi hai. Bas exam dates pehle pata honi chahiye."

describe("a small fix leaves it standing", () => {
  const s = sample("F01")
  const fixed = after(s, (r) => reword(r, "t002", "Exam ke time bhi shift change karna padega?"))
  const before = untouched(s)
  test("every line it gave me is still there", () => {
    assert.equal(fixed.withdrawn, null)
    assert.deepEqual(fixed.setAside, [])
    for (const part of ["nextCall", "leverage", "frameMoments", "recommendation", "sayDifferently"] as const) assert.deepEqual(fixed[part], before[part], part)
    assert.deepEqual(guesses(fixed), guesses(before))
  })
  test("its quotes use my words, and it says what I changed", () => {
    assert.equal(fixed.read.hypotheses[0]?.evidence[0]?.quote, "Exam ke time bhi shift change karna padega?")
    assert.equal(fixed.stall.firstUnanswered?.quote, "Exam ke time bhi shift change karna padega?")
    assert.deepEqual(fixed.fixes, [{ turnId: "t002", parts: [{ was: "Exam ke time bhi shift swap karna padega", now: "Exam ke time bhi shift change karna padega" }] }])
  })
  test("a fix in a line it doesn't quote changes nothing at all", () => {
    assert(!citedLines(planRecord(s, run(s))).has("t010"))
    assert.deepEqual(after(s, (r) => reword(r, "t010", "[laughs] Haan, wahi dikkat hai.")), before)
  })
  test("full stops and commas aren't changes", () => assert.deepEqual(after(s, (r) => reword(r, "t002", "Exam ke time bhi, shift swap karna padega")).fixes, []))
})

test("any one word, in any line, of any sample: never withdrawn, and every quote is in the corrected call", () => {
  let tried = 0
  for (const s of Object.values(FILES).filter((x) => x.strategy)) {
    const r = run(s)
    const [plan, before] = [planRecord(s, r), untouched(s, r)]
    for (const turn of r.transcript.turns) {
      for (const w of wordsOf(turn.text)) {
        for (const swap of ["", "xyz"]) {
          const text = turn.text.slice(0, w.start) + swap + turn.text.slice(w.end)
          const turns = r.transcript.turns.map((t): Turn => (t.id === turn.id ? { ...t, text } : t))
          const now = standingStrategy(plan, r.transcript, { turns })
          const where = `${s.id} ${turn.id} "${text}"`
          assert.equal(now.withdrawn, null, where)
          for (const q of quotesOf(now)) assert(quoteInText(q.quote, turns.find((t) => t.id === q.turnId)?.text ?? ""), `${where}: ${q.quote}`)
          // Only a "nahi", or the word that says what a line is about, can take anything with it.
          if (!negations(w.word) && !topicsIn(w.word).length) {
            assert.deepEqual(now.setAside, [], where)
            assert.deepEqual(guesses(now), guesses(before), where)
          }
          tried++
        }
      }
    }
  }
  assert(tried > 300, String(tried))
})

describe("F11. The fix that turns the line round", () => {
  const s = sample("F11")
  const now = after(s, (r) => reword(r, "t006", NAHI))
  test("the EMI guess and the advice built on it are set aside", () => {
    assert.equal(now.withdrawn, null)
    assert.deepEqual(parts(now), ["guess", "opener", "firstQuestion", "objectionPlan", "close", "realDecision", "likelyNextObjection", "caresMost", "whatMakesYesEasy"])
    assert.equal(now.setAside[0]?.text, "Can't comfortably afford the EMI")
    assert.deepEqual(now.nextCall, { opener: null, firstQuestion: null, objectionPlan: null, anchor: null, close: null, avoid: [] })
    assert.equal(now.recommendation, null)
  })
  test("everything else stays: the exam guess, their open question, and what I owe", () => {
    assert.deepEqual(guesses(now), ["Exams will clash with rotating shifts"])
    assert.equal(now.stall.firstUnanswered?.turnId, "t002")
    assert.deepEqual(now.stall.owed, ["Fee breakup"])
  })
  test("undoing the fix brings all of it back", () => {
    const back = (r: Run) => reword(reword(r, "t006", NAHI), "t006", line(r, "t006"))
    assert.deepEqual(after(s, back), untouched(s))
  })
  test("quoting less than the whole phrase makes no difference", () => {
    const short = deepCopy(s)
    if (short.strategy) short.strategy.hypotheses[0]!.ev = ["g6|EMI ka issue"]
    assert.deepEqual(parts(after(short, (r) => reword(r, "t006", NAHI))), parts(now))
  })
  test("when it wasn't the main guess, lines about nothing in particular stay", () => {
    const minor = deepCopy(s)
    if (minor.strategy) [minor.strategy.hypotheses[0]!.c, minor.strategy.hypotheses[1]!.c] = [0.4, 0.7]
    const x = after(minor, (r) => reword(r, "t006", NAHI))
    assert.equal(x.nextCall.close, "Aap bata do, kaunsa option theek lagta hai?")
    assert.equal(x.nextCall.firstQuestion, null, '"Monthly kitna comfortable rahega?" shares its word with the EMI guess')
    assert.equal(x.recommendation, "nurture")
  })
  test("a guess with another quote behind it stays, without the line that turned", () => {
    const more = deepCopy(s)
    more.turns[0]![3] = "Sir, fees thodi zyada lag rahi hai."
    if (more.strategy) more.strategy.hypotheses[0]!.ev = ["g1|fees thodi zyada lag rahi hai", "g6|EMI ka issue hai"]
    const x = after(more, (r) => reword(r, "t006", NAHI))
    assert.deepEqual(x.read.hypotheses[0]?.evidence.map((e) => e.turnId), ["t001"])
    assert(!parts(x).includes("guess"))
    assert.equal(x.nextCall.opener, null, "they now say EMI isn't the issue, so I don't open with it")
  })
  test("and as long as their worry has another quote, the lines about it stay too", () => {
    const more = deepCopy(s)
    more.turns[0]![3] = "Sir, fees thodi zyada lag rahi hai."
    more.turns[5]![3] = "EMI abhi nahi de paunga. Bas exam dates pehle pata honi chahiye."
    if (more.strategy) more.strategy.hypotheses[0]!.ev = ["g1|fees thodi zyada lag rahi hai", "g6|EMI abhi nahi de paunga"]
    const x = after(more, (r) => reword(r, "t006", "EMI abhi de paunga. Bas exam dates pehle pata honi chahiye."))
    assert.deepEqual(x.read.hypotheses[0]?.evidence.map((e) => e.turnId), ["t001"])
    assert.deepEqual([x.setAside, x.nextCall.opener], [[], "EMI ke baare mein aapne bola tha, uska solution nikaalte hain."])
  })
  test("the whole line decides, not only the part that was quoted, just as when an answer is first pasted", () => {
    const both = deepCopy(s)
    both.turns[5]![3] = "Fees zyada hai. EMI ka issue hai."
    if (both.strategy) both.strategy.hypotheses[0]!.ev = ["g6|Fees zyada hai"]
    assert.equal(untouched(both).read.hypotheses.length, 2)
    assert.deepEqual(guesses(after(both, (r) => reword(r, "t006", "Fees zyada hai. EMI ka issue nahi hai."))), ["Exams will clash with rotating shifts"])
  })
  test("the same line, not quoted by the strategy, still takes the EMI lines with it", () => {
    const loose = deepCopy(s)
    if (loose.strategy) loose.strategy.hypotheses.shift()
    const x = after(loose, (r) => reword(r, "t006", NAHI))
    assert.deepEqual(parts(x), ["opener", "realDecision", "likelyNextObjection", "whatMakesYesEasy"])
    assert.equal(x.fixes[0]?.turnId, "t006")
  })
})

test("the other way round: once EMI is an issue again, 'avoid EMI' is set aside and nothing else", () => {
  const x = after(sample("F01"), (r) => reword(r, "t006", "EMI ka issue hai. Bas exam dates pehle pata honi chahiye."))
  assert.deepEqual(x.setAside, [{ part: "avoid", text: "EMI or fees: they said that isn't the issue" }])
  assert.equal(guesses(x).length, 3)
})

test("a line that is now about something else no longer supports the guess", () => {
  const x = after(sample("F11"), (r) => reword(r, "t006", "Exam ka issue hai. Bas exam dates pehle pata honi chahiye."))
  assert.equal(x.withdrawn, null)
  assert.deepEqual(guesses(x), ["Exams will clash with rotating shifts"])
  assert.equal(x.nextCall.opener, null)
})

test("an amount I corrected isn't one I should say: it becomes a placeholder, wherever it was fixed", () => {
  const s = deepCopy(sample("F01"))
  s.turns[6]![3] = "Total 1,20,000 hai. Main aaj shaam chhe baje tak breakup bhej dunga."
  if (s.strategy) s.strategy.next.anchor = "Total 1,20,000 hai, do saal ka."
  assert.equal(untouched(s).nextCall.anchor, "Total 1,20,000 hai, do saal ka.")
  const x = after(s, (r) => reword(r, "t007", "Total 1,50,000 hai. Main aaj shaam chhe baje tak breakup bhej dunga."))
  assert.equal(x.nextCall.anchor, "Total [check amount] hai, do saal ka.")
  assert.deepEqual(x.setAside, [])
})

test("what I was told to say differently goes if I didn't say it that way", () => {
  const x = after(sample("F01"), (r) => reword(r, "t005", "Ek baar payment options nahi dekh lete hain."))
  assert.deepEqual([x.sayDifferently, x.frameMoments, parts(x)], [[], [], ["better"]])
})

test("a 'nahi' in a line of mine is mentioned, but doesn't settle or reopen a worry of theirs", () => {
  const s = deepCopy(sample("F01"))
  s.turns[6]![3] = "Fees refundable hai. Main aaj shaam chhe baje tak breakup bhej dunga."
  const x = after(s, (r) => reword(r, "t007", "Fees refundable nahi hai. Main aaj shaam chhe baje tak breakup bhej dunga."))
  assert(!citedLines(planRecord(s, run(s))).has("t007"))
  assert.deepEqual([x.setAside, x.fixes], [[], [{ turnId: "t007", parts: [{ was: "Fees refundable hai", now: "Fees refundable nahi hai" }] }]])
})

describe("what still withdraws it", () => {
  const by = (speaker: Turn["speaker"]) => (r: Run) => edited(r, (t) => (t.id === "t006" ? { ...t, speaker } : t))
  test("changing who said a line it quotes. My own words are no evidence of their worry", () => {
    const x = after(sample("F11"), by("counsellor"))
    assert.equal(x.withdrawn, "speaker")
    assert.deepEqual(guesses(x), ["Exams will clash with rotating shifts"])
    assert(Object.values(x.nextCall).every((v) => v === null || (Array.isArray(v) && !v.length)))
    assert.deepEqual(evidenceOf(sample("F11"), by("counsellor")(run(sample("F11"))), run(sample("F11"))).strategy, x)
  })
  test("a parent saying it instead still withdraws the advice, but it stays a fair guess", () => {
    const x = after(sample("F11"), by("other"))
    assert.equal(x.withdrawn, "speaker")
    assert.deepEqual(x.read.hypotheses[0]?.evidence, [{ turnId: "t006", quote: "EMI ka issue hai", role: "other" }])
  })
  test("rewriting most of a line it quotes", () => {
    const x = after(sample("F01"), (r) => reword(r, "t004", "Fees kab tak bharni hai, bataiye"))
    assert.equal(x.withdrawn, "rewritten")
    assert.equal(x.nextCall.opener, null)
    assert.deepEqual(x.read.hypotheses[0]?.evidence.map((e) => e.turnId), ["t002", "t006"])
  })
  test("not knowing what the line used to say", () => {
    const [s, r] = [sample("F11"), run(sample("F11"))]
    const plan = planRecord(s, r)
    assert.equal(standingStrategy(plan, null, r.transcript).withdrawn, null)
    const x = standingStrategy(plan, null, reword(r, "t006", NAHI).transcript)
    assert.deepEqual([x.withdrawn, guesses(x)], ["rewritten", ["Exams will clash with rotating shifts"]])
  })
})
