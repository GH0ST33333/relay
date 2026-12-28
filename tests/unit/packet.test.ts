import { describe, test } from "node:test"
import assert from "node:assert/strict"
import { AADHAAR, EMAIL, PAN, PHONE, PHONE_2, talk } from "./helpers"
import { criterionIds, OPEN, rubric, run, sample } from "./pipeline"
import { buildReviewPacket, buildStrategyPacket, buildTranscribePacket } from "../../src/domain/packet/build"
import { fill, PROMPTS, slotsIn, transcriptionRules } from "../../src/domain/packet/prompts"
import { hideFor, possibleNames, redact, redactTurns, restoreQuote } from "../../src/domain/packet/redact"
import { quoteInText } from "../../src/domain/validate/quotes"
import { sha256Hex } from "../../src/infra/crypto"

const ids = { packetId: "pkt_1", callId: "cal_1", sourceRevision: 0, rubricVersion: rubric.version }

describe("prompt files (§6.3)", () => {
  /** SHA-256 of each prompt's text. Changing a word means a new version and a new line here. */
  const EXACT: Record<string, string> = {
    "transcribe.v1": "f5038f5ca6c5224f04f00f3716c1bfb0a3bd7bc5e980845f9960fa7ef07bf165",
    "reviewer.v5": "240b77f79776f76a4451947c10a362d82f9a4bf7d90ecff07888bf756d678bb0",
    "strategist.v3": "dbf6dac054e310211021a5ef16cd53ce29c8fb5de59d50e667616d3fc301d442",
    "repair.v1": "1e87fcbfcd46ae163c8b85462ef8f84e85caf2152e844e5ab50aff75bdc2fe52",
  }
  test("each is word for word the text in the spec", async () => {
    for (const p of Object.values(PROMPTS)) assert.equal(await sha256Hex(p.body), EXACT[p.version], p.version)
  })
  test("a slot that is missing or unknown stops the packet", () => {
    assert.throws(() => fill("a {{x}}", {}), /Missing: x/)
    assert.throws(() => fill("a {{x}}", { x: "1", y: "2" }), /Unknown: y/)
    assert.equal(fill("{{x}} $& {{x}}", { x: "$1 {{y}}" }), "$1 {{y}} $& $1 {{y}}", "values are inserted as plain text")
  })
  test("Review mode embeds all eight transcription rules", () => assert.equal(transcriptionRules().match(/^\d\. /gm)?.length, 8))
})

describe("packets", () => {
  const review = buildReviewPacket({ ids, rubric, lessons: [{ text: "A dated deadline isn't false urgency." }], transcript: null, hide: [] })
  test("every slot is filled, and the six values to repeat are all there", () => {
    const packets = [review, buildTranscribePacket(ids)]
    for (const { text } of packets) {
      assert.equal(slotsIn(text).size, 0)
      for (const line of [`"packetId": "pkt_1"`, `"callId": "cal_1"`, `"sourceRevision": 0`, `"rubricVersion": "5.1.0"`]) assert(text.includes(line), line)
    }
    assert(review.text.includes(`"promptVersion": "reviewer.v5"`) && review.text.includes(`"step": "review_with_transcript"`))
    assert(review.text.includes("A dated deadline isn't false urgency."))
    for (const id of criterionIds) assert(review.text.includes(id), id)
  })
  test("a review packet has no memory, playbook, outcome or past call in it (§11.4)", () => assert.doesNotMatch(review.text, /playbook|similar past calls|converted|earlier calls/i))
  test("text mode carries the checked turns with g-numbers, hidden details and all", () => {
    const turns = talk(`L@00:05: Mera number ${PHONE} hai`, "C@00:09: Theek hai Asha ji")
    const p = buildReviewPacket({ ids: { ...ids, sourceRevision: 2 }, rubric, lessons: [], transcript: { turns, speakerConfirmed: true }, hide: [{ text: "Asha", as: "LEARNER" }] })
    assert(p.text.includes("g1 [00:05] LEARNER: Mera number [PHONE] hai\ng2 [00:09] COUNSELLOR: Theek hai [LEARNER] ji"))
    assert(!p.text.includes(PHONE) && !p.text.includes("Asha"))
    assert.deepEqual(p.gMap, { g1: "t001", g2: "t002" })
    assert(p.text.includes(`"step": "review"`) && p.text.includes(`"sourceRevision": 2`))
  })
  test("a strategy packet never shows a score, and states the contact rule", () => {
    const r = run(sample("F01"))
    const build = (state: "open" | "opt_out" | "learner_initiative") => buildStrategyPacket({
      ids, transcript: r.transcript, review: r.review, purpose: r.review.purpose, contact: { ...OPEN, state }, now: 0, hide: [], memory: { learnerHistory: "", lessons: "", playbook: "", examples: "" },
    }).text
    const text = build("open")
    assert.match(text, /Question, open: exam timing \(g2 "Exam ke time bhi shift swap karna padega\?", asked again at g4\)/)
    const summary = text.slice(text.indexOf("validated review"), text.indexOf("- Contact rules"))
    assert.doesNotMatch(summary, /\brated?\b|\bscore: |\b\d+\/100|Counselling \d/i)
    assert.match(build("opt_out"), /STOP MODE/)
    assert.match(build("learner_initiative"), /Do not suggest calling them back/)
  })
})

describe("redaction (§6.5)", () => {
  const hide = hideFor({ displayName: "Asha Verma", hidden: [{ text: "12 MG Road", as: "ADDRESS" }, { text: "Rakesh", as: "LEARNER" }] })
  const spaced = `${PHONE.slice(0, 5)} ${PHONE.slice(5)}`
  const card = ["4111", "1111", "1111", "1111"].join(" ")
  test("each kind of detail", () => {
    const cases: [string, string][] = [
      [`call ${PHONE}`, "call [PHONE]"], [`+91-${PHONE}`, "[PHONE]"], [`0${PHONE_2}`, "[PHONE]"], [spaced, "[PHONE]"], [PHONE.split("").join(" "), "[PHONE]"], [PHONE.match(/../g)?.join("-") ?? "", "[PHONE]"],
      [`mail ${EMAIL}.`, "mail [EMAIL]."], [`aadhaar ${AADHAAR}`, "aadhaar [ID]"], [AADHAAR.match(/.{4}/g)?.join(" ") ?? "", "[ID]"], [`PAN ${PAN}`, "PAN [ID]"], [PAN.toLowerCase(), "[ID]"], [`card ${card}`, "card [ID]"],
      ["nine eight seven six five four three two one zero", "[PHONE]"], ["nau aath saat double six paanch chaar teen do ek", "[PHONE]"],
      ["Asha ji, asha verma, VERMA", "[LEARNER] ji, [LEARNER], [LEARNER]"], ["Rakesh se poochna", "[LEARNER] se poochna"], ["12 MG Road pe rehta hoon", "[ADDRESS] pe rehta hoon"],
    ]
    for (const [text, expected] of cases) assert.equal(redact(text, hide).text, expected, text)
  })
  test("ordinary call content is left alone", () => {
    for (const text of ["Total 1,20,000 hai, 30-30 hazaar", "kal 7 baje, 15 Jan 2027", "ek do din mein", "2025-26 session", "Ashadh mahina", "teen saal, chhe semester", "10 12 15 hazaar", "1,20,000 1,30,000 1,40,000"]) assert.equal(redact(text, hide).text, text)
  })
  test("the marks point at the tokens, for the preview", () => {
    const r = redact(`Asha, ${PHONE}`, hide)
    assert.deepEqual(r.marks.map((m) => r.text.slice(m.start, m.end)), ["[LEARNER]", "[PHONE]"])
  })
  test("the original turns are never changed", () => {
    const turns = talk(`L: Asha bol rahi hoon, ${PHONE}`)
    redactTurns(turns, hide)
    assert(turns[0]?.text.includes(PHONE))
  })
  test("a quote of hidden text is restored and matches the original turn", () => {
    const turns = talk(`L: Main Asha, mera number ${PHONE}, papa Rakesh hain`, "L: Asha hoon")
    const { turns: shown, tokens } = redactTurns(turns, hide)
    assert.equal(shown[0]?.text, "Main [LEARNER], mera number [PHONE], papa [LEARNER] hain")
    for (const quote of ["Main [LEARNER], mera number [PHONE]", "papa [LEARNER] hain", shown[0]?.text ?? ""]) assert(quoteInText(restoreQuote(quote, "t001", turns, tokens), turns[0]?.text ?? ""), quote)
    assert.equal(restoreQuote("papa [LEARNER] hain", "t002", turns, tokens), "papa [LEARNER] hain", "not in that turn, so it stays unmatched")
  })
  test("names I haven't marked are pointed out", () => {
    const turns = talk("C: Namaste, Sunita ji?", "L: Haan ji, main Sunita bol rahi hoon", "C: Theek hai sir ji", "L: Mera naam Asha hai")
    assert.deepEqual(possibleNames(turns, hide), ["Sunita"])
  })
})
