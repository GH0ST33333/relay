import { describe, test } from "node:test"
import assert from "node:assert/strict"
import { deepCopy, talk } from "./helpers"
import { criterionIds, details, envelopeFor, rating, run, sample } from "./pipeline"
import { checkClaims, factsSaid } from "../../src/domain/validate/claims"
import { locateQuote, normaliseQuote, quoteInText } from "../../src/domain/validate/quotes"
import { compact, combinedAnswer, conform, RATING_EXAMPLE, RATING_SCHEMA, type SchemaIssue } from "../../src/domain/validate/schema"
import { applyRepair, readReviewBody } from "../../src/domain/validate/answer"
import { asSaid } from "../../src/domain/validate/review"
import { resolveDue } from "../../src/domain/detect/when"
import { unsafeSuggestion } from "../../src/domain/validate/suggestions"
import { reviewOf, transcriptOf, type Sample } from "../../src/services/samples"
import { buildRepairMessage } from "../../src/domain/packet/build"

/** F2 with one thing changed, run through the whole path. */
const change = (edit: (s: Sample) => void, id = "F02") => {
  const s = deepCopy(sample(id))
  edit(s)
  return run(s)
}

describe("quotes (§7.2)", () => {
  test("only the listed clean-ups count as the same", () => {
    const text = "Haan, fees kitni hai? 1,20,000 — theek hai... [pause 3s] nahi!"
    for (const q of ["haan fees kitni hai", "Fees KITNI he", "120000", "thik hai", "hai nai", "ha, fees"]) assert(quoteInText(q, text), q)
    for (const q of ["fees kitna hai", "fee kitni hai", "fees hai", "kitn", ""]) assert(!quoteInText(q, text), q)
  })
  test("markers, curly quotes and invisible joiners are ignored", () => {
    assert.equal(normaliseQuote("“It’s” [unclear number] ok"), "its ok")
    assert(quoteInText("परीक्षा कब है", "परीक्षा\u200d कब है?"))
  })
  test("'main' is never folded into 'mein': it can mean 'I'", () => assert(!quoteInText("shift mein", "shift main")))
  test("a quote in another turn is moved only when it is long enough and unique", () => {
    const turns = talk("L: Exam kab hote hain sir", "C: Haan ji", "L: Haan ji", "L: Fees zyada hai", "C: Fees zyada hai")
    assert.deepEqual(locateQuote("exam kab hote hain", "t002", turns).kind, "moved")
    assert.equal(locateQuote("haan ji", "t001", turns).kind, "none")
    assert.equal(locateQuote("fees zyada hai", "t001", turns).kind, "none", "in two turns, so moving it would be a guess")
  })
})

describe("evidence (§15.2)", () => {
  test("an invented quote is dropped, and a rating that had nothing else becomes unknown", () => {
    const r = change((s) => { s.review.ratings["A.discovery"] = { r: 4, why: "x", ev: ["g3|aapka budget kitna hai bataiye"] } })
    assert.deepEqual([rating(r, "A.discovery").status, rating(r, "A.discovery").rating], ["unknown", null])
    assert.match(details(r.review.validation.rejections), /"aapka budget kitna hai bataiye" was quoted from t003, but t003 says/)
  })
  test("with other good evidence left, the rating stands", () => {
    const r = change((s) => { s.review.ratings["A.discovery"] = { r: 4, why: "x", ev: ["g3|made up words here", "g5"] } })
    assert.equal(rating(r, "A.discovery").rating, 4)
    assert.equal(rating(r, "A.discovery").evidence.length, 1)
  })
  test("a real quote under the wrong number is re-pointed, with a note", () => {
    const r = change((s) => { s.review.ratings["A.discovery"] = { r: 4, why: "x", ev: ["g9|MBA abhi kyun karna hai? Kya badalna hai aapko?"] } })
    assert.deepEqual(rating(r, "A.discovery").evidence.map((e) => e.turnId), ["t003"])
    assert.match(details(r.review.validation.fixes), /was quoted from t009, but it was said at t003/)
  })
  test("a response that comes before the move is refused", () => {
    const r = change((s) => { s.review.ratings["B.implication"] = { r: 4, why: "x", ev: ["g11"], resp: ["g4"], landed: true } })
    assert.match(details(r.review.validation.rejections), /The line at t004 was given as their response, but it comes before/)
    assert.deepEqual([rating(r, "B.implication").rating, rating(r, "B.implication").landed], [2, false])
  })
  test("the learner's words can't earn me a rating", () => {
    const r = change((s) => { s.review.ratings["B.learner_voiced_plan"] = { r: 4, why: "x", ev: ["g28"], resp: ["g30"], landed: true } })
    assert.equal(rating(r, "B.learner_voiced_plan").status, "unknown")
    assert.match(details(r.review.validation.rejections), /using only the other side's words/)
  })
  test("a miss needs no reply from them, so it stays visible as a miss", () => {
    const r = change((s) => { s.review.ratings["B.decision_maker"] = { r: 0, why: "Ignored 'wife se baat karni hai'.", ev: ["g22"], resp: [], landed: false } })
    assert.deepEqual([rating(r, "B.decision_maker").status, rating(r, "B.decision_maker").rating], ["rated", 0])
  })
  test("landed: false with a 4 is counted as 2, with a note", () => {
    const r = change((s) => { s.review.ratings["B.true_anchor"] = { r: 4, why: "x", ev: ["g17"], resp: ["g18"], landed: false } })
    assert.equal(rating(r, "B.true_anchor").rating, 2)
    assert.match(details(r.review.validation.fixes), /was rated 4, but the move didn't land. Counted as 2/)
  })
  test("a straight answer to a price question is never a miss; a monthly amount without the total still is (§9.4)", () => {
    const answered = (line: string) => rating(change((s) => {
      s.turns[18] = ["C", "04:35", "04:52", line]
      s.review.ratings["B.true_anchor"] = { r: 1, why: "x", ev: ["g19"], resp: ["g20"], landed: false }
    }), "B.true_anchor")
    assert.equal(answered("Haan, EMI lagbhag 5,000 per month padegi, total wahi 1,20,000.").status, "na")
    assert.deepEqual([answered("Haan, EMI lagbhag 5,000 per month padegi.").status, answered("Haan, EMI lagbhag 5,000 per month padegi.").rating], ["rated", 1])
  })
  test("a moment whose move was the learner's is dropped", () => {
    const r = change((s) => { s.review.moments = [{ t: "mirroring", move: ["g4"], resp: ["g6"], label: "added_detail", landed: true, alt: null }] })
    assert.deepEqual(r.review.moments, [])
  })
})

describe("rubric checks (§7.1.6)", () => {
  const raw = (edit: (body: ReturnType<typeof reviewOf>) => void) => {
    const s = sample("F02")
    const body = reviewOf(s, criterionIds)
    edit(body)
    return run(s, { text: JSON.stringify({ ...envelopeFor(s), transcript: transcriptOf(s), review: body }) })
  }
  test("a criterion rated twice is refused; a missing one is added as unknown; a made-up one is ignored", () => {
    const r = raw((b) => {
      const [first, second] = b.ratings
      assert(first && second)
      b.ratings = [...b.ratings.filter((x) => x.criterionId !== second.criterionId), { ...first, rating: 1 }, { ...first, criterionId: "A.charm" }]
    })
    assert.equal(rating(r, "A.opening_agenda").status, "unknown")
    assert.match(details(r.review.validation.rejections), /"Opening and agenda" was rated 2 times/)
    assert.equal(rating(r, "A.discovery").status, "unknown")
    assert.match(details(r.review.validation.fixes), /Gemini didn't rate "Discovery"/)
    assert.match(details(r.review.validation.fixes), /"A.charm" isn't in this rubric/)
    assert.equal(r.review.ratings.length, 21)
  })
  test("'na' needs a reason, and 'rated' needs a number", () => {
    const r = raw((b) => {
      b.ratings = b.ratings.map((x) => (x.criterionId === "A.discovery" ? { ...x, status: "na", rating: null, reason: " " } : x.criterionId === "A.listening" ? { ...x, rating: null } : x))
    })
    assert.deepEqual([rating(r, "A.discovery").status, rating(r, "A.listening").status], ["unknown", "unknown"])
  })
  test("one broken item doesn't cost the others, and a missing section shows as unavailable", () => {
    const r = raw((b) => {
      const flags = b.flags as unknown[]
      flags.push({ code: "being_rude", severity: "hard", evidence: [], explanation: "", verification: "unverified" })
      ;(b.ratings[3] as { rating: unknown }).rating = 2.5
      delete (b as { promises?: unknown }).promises
    })
    assert.match(details(r.review.validation.rejections), /should be one of false_urgency/)
    assert.match(details(r.review.validation.rejections), /whole number from 0 to 4/)
    assert.match(details(r.review.validation.rejections), /"promises" section couldn't be read/)
    assert.equal(rating(r, "A.opening_agenda").rating, 4)
    assert.equal(r.review.status, "partially_accepted")
  })
})

describe("claims and suggestions (§7.1.5, §1.4)", () => {
  const said = factsSaid(["Total fee 1,20,000 hai, EMI 5,000 per month.", "Pachaas hazaar zyada hai", "6-8 lakh lagte", "40% marks", "15 January tak"])
  test("an amount nobody said becomes a placeholder; one said in another form is fine", () => {
    assert.equal(checkClaims("Fees 99,000 hai", said).line, "Fees [check amount] hai")
    for (const line of ["1.2 lakh total", "50k zyada", "8 lakh tak", "₹5,000", "40 percent chahiye", "Jan 15 ko"]) assert.deepEqual(checkClaims(line, said).unsupported, [], line)
    assert.equal(checkClaims("20 March tak 30% off", said).line, "[check date] tak [check amount] off")
  })
  test("a plan may propose a weekday and time", () => assert.deepEqual(checkClaims("Monday shaam 7 baje baat karein?", said).unsupported, []))
  test("in a review, the better line keeps its words and loses the number", () => {
    const r = change((s) => { s.review.coaching.fix = [["Say the total.", ["g17"], "Total 95,000 hai, sab included."]] })
    assert.equal(r.review.coaching.fix[0]?.betterLine, "Total [check amount] hai, sab included.")
  })
  test("a suggestion that pressures is removed, with the reason", () => {
    for (const line of ["Sirf aaj tak ye fees hai", "Placement guaranteed hai", "Peeche reh jaoge", "Sirf 4,999 per month!", "No-cost EMI milti hai"]) assert(unsafeSuggestion(line), line)
    for (const line of ["Decision aapka hai", "Total 1,20,000 hai, 5,000 per month", "Placement guarantee nahi de sakta", "Aaj hi bhej dunga"]) assert.equal(unsafeSuggestion(line), null, line)
    const r = change((s) => { s.review.coaching.practise = "Sir sirf aaj tak ka offer hai" })
    assert.equal(r.review.coaching.practiseLine, null)
    assert.match(details(r.review.validation.rejections), /pushes a deadline or scarcity nobody confirmed/)
  })
  test("claims to read lying or a personality are removed", () => {
    const r = change((s) => { s.review.learner.fear = ["The learner is lying about the budget", ["g22"], "high"]; s.review.learner.motive = ["Introvert who avoids conflict", ["g8"], "low"] })
    assert.deepEqual([r.review.learnerSnapshot.hiddenFear, r.review.learnerSnapshot.primaryMotive], [null, null])
  })
})

describe("questions and promises (§7.1.7)", () => {
  test("a due time shortened by Gemini still counts when every word was said, in order", () => {
    const line = "Kal lunch mein HR se poochunga, phir shaam 6 baje aapko WhatsApp karunga."
    assert.equal(asSaid("phir shaam 6 baje", line), "phir shaam 6 baje")
    assert.equal(asSaid("kal shaam 6 baje", line), "Kal … shaam 6 baje")
    assert.equal(resolveDue(asSaid("kal shaam 6 baje", line), line, "2026-12-22T13:05:00+05:30"), "2026-12-23T18:00:00+05:30")
    assert.equal(asSaid("kal shaam 6 baje", "Kal bataya tha, kal office se shaam 6 baje bhejunga"), "kal … shaam 6 baje", "the nearer kal")
    for (const [words, said, why] of [
      ["kal shaam 6 baje", "Kal HR se poochunga, parso shaam 6 baje batata hoon.", "another day in between"],
      ["kal shaam 6 baje", "Kal subah 10 baje HR se milunga, phir shaam 6 baje call.", "another time in between"],
      ["shaam 6 baje kal", line, "not in that order"],
      ["kal shaam 7 baje", line, "7 was never said"],
    ] as const) assert.equal(asSaid(words, said), null, why)
  })
  test("'answered' needs a later line of mine", () => {
    const r = change((s) => { s.review.questions = [{ q: "g14|Exams kab hote hain?", topic: "exam timing", answer: ["g13"], status: "answered", confirmed: true }] })
    assert.equal(r.review.questions[0]?.status, "unknown")
  })
  test("'agreed' needs the other side to agree", () => {
    const r = change((s) => { s.review.promises = [{ by: "counsellor", do: "Send a plan", due: "kal", agreed: "agreed", ev: ["g25"] }] })
    assert.equal(r.review.promises[0]?.agreement, "agreed", "'Haan ye sahi rahega' follows")
    const none = change((s) => { s.review.promises = [{ by: "learner", do: "Bring the wife", due: null, agreed: "agreed", ev: ["g24"] }] })
    assert.equal(none.review.promises[0]?.agreement, "proposed")
  })
  test("due words that weren't said give no due time", () => {
    const r = change((s) => { s.review.promises = [{ by: "counsellor", do: "Send dates", due: "aaj shaam 6 baje", agreed: "proposed", ev: ["g15"] }] })
    assert.deepEqual([r.review.promises[0]?.dueWords, r.review.promises[0]?.dueAt], [null, null])
  })
})

describe("answer format (§6.4)", () => {
  test("the prompt's example passes the checker it comes from", () => {
    const issues: SchemaIssue[] = []
    assert(conform(RATING_SCHEMA, RATING_EXAMPLE, "", issues).ok)
    assert.deepEqual(issues, [])
  })
  test("every key and every allowed value in the schema is in the compact version", () => {
    const schema = combinedAnswer(envelopeFor(sample("F01")))
    const text = compact(schema)
    const walk = (node: unknown): void => {
      if (typeof node !== "object" || node === null) return
      const s = node as { properties?: Record<string, unknown>; items?: unknown; anyOf?: unknown[]; enum?: string[]; const?: unknown; title?: string }
      for (const [k, v] of Object.entries(s.properties ?? {})) {
        assert(text.includes(`"${k}"`), k)
        walk(v)
      }
      for (const v of s.enum ?? []) assert(text.includes(`"${v}"`), v)
      if (s.const !== undefined) assert(text.includes(JSON.stringify(s.const)), String(s.const))
      walk(s.items)
      s.anyOf?.forEach(walk)
    }
    walk(schema)
  })
  test("every object in the schema refuses unknown keys", () => {
    const text = JSON.stringify(combinedAnswer(envelopeFor(sample("F01"))))
    assert.equal(text.match(/"type":"object"/g)?.length, text.match(/"additionalProperties":false/g)?.length)
  })
  test("harmless slips are tidied: case, spaces, numbers as text, extra keys", () => {
    const issues: SchemaIssue[] = []
    const out = conform(RATING_SCHEMA, { ...RATING_EXAMPLE, status: "Rated", rating: "3", landed: "true", mood: "good" }, "r", issues)
    assert(out.ok)
    assert.deepEqual(out.ok && [(out.value as typeof RATING_EXAMPLE).status, (out.value as typeof RATING_EXAMPLE).rating], ["rated", 3])
    assert.deepEqual(issues.map((i) => i.lost), [false])
  })
})

describe("repair (§6.2, §6.3.4)", () => {
  const s = sample("F02")
  const r = change((x) => { x.review.ratings["A.discovery"] = { r: 4, why: "x", ev: ["g3|made up words here"] } })
  const g = Object.fromEntries(Object.entries(r.transcript.gMap).map(([k, v]) => [v, k]))
  const ids = { packetId: "pkt_x", callId: "cal_x", sourceRevision: 0, rubricVersion: "5.1.0" }
  test("the message names the exact problem in Gemini's own numbering, and asks for that part only", () => {
    const m = buildRepairMessage({ ids, stage: "review", problems: r.review.validation.rejections, gNumbers: g }) ?? ""
    assert.match(m, /"made up words here" was quoted from g3, but g3 says "Sabse pehle, MBA abhi kyun karna hai\?/)
    assert.match(m, /SECTION: ratings \(only A.discovery\)/)
    assert.match(m, /"packetId": "pkt_x"/)
    assert.doesNotMatch(m, /\bt\d{3}\b/)
    assert.doesNotMatch(m, /"moments"/)
  })
  test("nothing worth asking for gives no message", () => {
    assert.equal(buildRepairMessage({ ids, stage: "review", problems: [{ kind: "unsafe_line", path: "coaching.practiseLine", detail: "x" }], gNumbers: g }), null)
  })
  test("a repair replaces only what was asked about", () => {
    const { source } = readReviewBody(reviewOf(s, criterionIds), r.transcript.gMap)
    const fixed = { criterionId: "A.discovery", status: "rated", rating: 3, landed: null, reason: "ok", evidence: [{ g: "g3", quote: "MBA abhi kyun karna hai?" }], responseEvidence: [], betterLine: null, confidence: "high" }
    const out = applyRepair(source, { packetId: "pkt_x", callId: "cal_x", ratings: [fixed] }, r.transcript.gMap)
    assert.deepEqual(out.repaired, ["ratings"])
    assert.equal(out.source.ratings.length, 21)
    assert.equal(out.source.ratings.find((x) => x.criterionId === "A.discovery")?.rating, 3)
    assert.deepEqual(out.source.moments, source.moments)
  })
})
