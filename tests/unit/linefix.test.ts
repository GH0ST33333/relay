import { describe, test } from "node:test"
import assert from "node:assert/strict"
import { FILES } from "./pipeline"
import { negations } from "../../src/domain/detect/lexicon"
import { dismissedTopics } from "../../src/domain/detect/topics"
import { changedParts, followQuote, isSmallFix } from "../../src/domain/validate/linefix"
import { normaliseQuote, quoteInText, wordsOf } from "../../src/domain/validate/quotes"

const F11 = "EMI ka issue hai. Bas exam dates pehle pata honi chahiye."
const FIXED = "EMI ka issue nahi hai. Bas exam dates pehle pata honi chahiye."

test("a line's words are exactly the words quotes are compared by, each at its own place", () => {
  const lines = [...Object.values(FILES).flatMap((s) => s.turns.map((t) => t[3])), "Total 1,20,000 hai, ya 1.2 lakh?", "[pause 3s] Haan... [laughs] theek hai", "Can't say — ‘maybe’ next week", "फीस कितनी है? मुझे चिंता है।", "a\uFEFFb  c", "…", ""]
  assert(lines.length > 100)
  for (const line of lines) {
    const words = wordsOf(line)
    assert.equal(words.map((w) => w.word).join(" "), normaliseQuote(line), line)
    for (const w of words) assert.equal(normaliseQuote(line.slice(w.start, w.end)), w.word, line)
  }
})

describe("a small fix: up to half of the words, and one word always", () => {
  const cases: [string, string, boolean][] = [
    [F11, FIXED, true],
    ["Haan", "Nahi", true],
    ["Total 1,20,000 hai", "Total 1,50,000 hai", true],
    ["Fees [unclear] hai", "Fees zyada hai", true],
    ["Sir, shifts rotate hoti hain.", "Sir shifts rotate hoti hain", true],
    ["Main do din mein batata hoon", "Main teen din baad batata hoon", true],
    ["Fees chalis hazaar", "Fees 40,000", true],
    ["Haan ji", "Nahi sir", false],
    ["Exam ka kya?", "Fees kab bharni hai?", false],
    ["Theek hai", "Theek hai, lekin fees thodi zyada hai mere liye", false],
  ]
  for (const [before, after, small] of cases) test(`"${before}" → "${after}"`, () => assert.equal(isSmallFix(before, after), small))
})

describe("a quote after its line was fixed", () => {
  const cases: [string, string, string, string | null][] = [
    ["EMI ka issue hai", F11, FIXED, "EMI ka issue nahi hai"],
    ["Bas exam dates pehle pata honi chahiye", F11, FIXED, "Bas exam dates pehle pata honi chahiye"],
    ["fees thodi zyada", "Mujhe fees thodi zyada lag rahi hai", "Mujhe fees thoda zyada lag rahi hai", "fees thoda zyada"],
    ["thodi zyada", "Mujhe fees thodi zyada lag rahi hai", "Mujhe fees thoda zyada lag rahi hai", "thoda zyada"],
    ["fees thodi", "Mujhe fees thodi zyada lag rahi hai", "Mujhe fees thoda zyada lag rahi hai", "fees thoda"],
    ["toh MBA karna hai", "Main toh MBA karna hai", "Main MBA karna hai", "MBA karna hai"],
    ["MBA", "MBA karna hai", "BBA karna hai", "BBA"],
    ["Total 1,20,000", "Total 1,20,000 hai", "Total 1,50,000 hai", "Total 1,50,000"],
    ["do sau rupaye", "Bas do sau rupaye bache hain", "Bas 200 rupaye bache hain", "200 rupaye"],
    ["मुझे फीस की चिंता है", "मुझे फीस की चिंता है, सर", "मुझे फीस की थोड़ी चिंता है, सर", "मुझे फीस की थोड़ी चिंता है"],
    ["Exam kab hote hain?", "Haan, mil gaya. Exam kab hote hain? Batao", "Haan, mil gaya. Exam kab hota hai? Batao", "Exam kab hota hai?"],
    ["[laughs] Haan, wahi problem hai.", "[laughs] Haan, wahi problem hai.", "[laughs] Haan, wahi dikkat hai.", "[laughs] Haan, wahi dikkat hai."],
    ["Theek hai", "Theek hai", "Theek hai, lekin fees thodi zyada hai mere liye", "Theek hai"],
    ["Monday pakka", "Monday pakka", "Dekhte hain", null],
    ["toh", "Main toh MBA karna hai", "Main MBA karna hai", null],
    ["kabhi nahi bola", F11, FIXED, null],
  ]
  for (const [quote, before, after, expected] of cases) {
    test(`"${quote}" after "${after}"`, () => {
      const found = followQuote(quote, before, after)
      assert.equal(found?.quote ?? null, expected)
      if (found) assert(quoteInText(found.quote, after), "always the line's own words")
    })
  }
  test("it says which thought the quote sat in, so a 'nahi' next to it isn't missed", () => {
    assert.deepEqual(followQuote("EMI ka issue", F11, FIXED), { quote: "EMI ka issue", was: "EMI ka issue hai", now: "EMI ka issue nahi hai" })
  })
})

describe("the thoughts a fix touched", () => {
  const cases: [string, string, { was: string; now: string }[]][] = [
    [F11, FIXED, [{ was: "EMI ka issue hai", now: "EMI ka issue nahi hai" }]],
    ["Haan sir, fees thodi hai. Exam kab hai?", "Haan sir, fees zyada hai. Exams kab hai?", [{ was: "fees thodi hai", now: "fees zyada hai" }, { was: "Exam kab hai", now: "Exams kab hai" }]],
    ["EMI theek hai. Exam kab hai?", "EMI theek hai nahi. Exam kab hai?", [{ was: "EMI theek hai", now: "EMI theek hai nahi" }]],
    ["EMI theek nahi. Exam kab hai?", "EMI theek. Exam kab hai?", [{ was: "EMI theek nahi", now: "EMI theek" }]],
    ["Theek hai", "Theek hai. Kal call karna", [{ was: "", now: "Kal call karna" }]],
    ["Theek hai. Kal call karna", "Theek hai", [{ was: "Kal call karna", now: "" }]],
    ["Sir, shifts rotate hoti hain.", "Sir shifts rotate hoti hain", []],
  ]
  for (const [before, after, parts] of cases) test(`"${before}" → "${after}"`, () => assert.deepEqual(changedParts(before, after), parts))
})

test("counting how often a line says no", () => {
  const cases: [string, number][] = [
    ["EMI ka issue hai", 0], ["EMI ka issue nahi hai", 1], ["Nahi nahi, theek hai", 1], ["nahin, nahi sir", 1], ["Mat kariye", 1], ["I can't afford it", 1], ["I cant afford it", 1], ["मुझे नहीं करना", 1],
    ["Fees nahi hai aur time bhi nahi hai", 2], ["Theek hai na?", 0], ["I want this", 0], ["", 0],
  ]
  for (const [text, n] of cases) assert.equal(negations(text), n, text)
})

test("a comma inside an amount doesn't end the sentence", () => {
  assert.deepEqual(dismissedTopics("EMI 4,999 mein koi dikkat nahi hai"), ["fees"])
  assert.deepEqual(dismissedTopics("1.2 lakh fees ka issue nahi hai, exam ka hai"), ["fees"])
})
