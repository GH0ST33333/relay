/**
 * §8.1. Every detector reads a transcript and returns candidates, never verdicts. Bump DETECTOR_VERSION whenever a
 * pattern here or in the lexicon changes, so an old review still says which rules it was checked with.
 */
import type { ContactStateKind, DetectorCandidate, FlagCode, Turn } from "../types"
import { CHANGE_STRENGTH, CHANGE_TALK, FEELING_OR_MOTIVE, HESITATION_START, isPoliteness, PROBLEM_WORD, SUSTAIN_TALK } from "./lexicon"
import { firstHit, has, hits, pattern, tokens, w, type Hit } from "./match"
import { findAmounts, formatInr, instalmentAmounts, statesTotal } from "./money"
import { keywords, mainTopic, mentionsTopic, overlap, TOPIC_LABEL } from "./topics"
import { findDates, TIME_WORDS } from "./when"

export const DETECTOR_VERSION = "1"

export type DetectContext = { turns: readonly Turn[]; learnerNames: readonly string[] }
type Detector = (ctx: DetectContext) => DetectorCandidate[]

const byCounsellor = (t: Turn) => t.speaker === "counsellor"
const byLearner = (t: Turn) => t.speaker === "learner"
/** The learner's side of the call: the learner, or a parent or spouse who joined. */
const byTheirSide = (t: Turn) => t.speaker === "learner" || t.speaker === "other"

const candidate = (detector: string, turn: Turn, hit: Hit, note: string, flag: FlagCode | null = null): DetectorCandidate => ({
  detector, turnId: turn.id, span: [hit.start, hit.end], matchedText: hit.text, note, flag,
})
const whole = (turn: Turn): Hit => ({ start: 0, end: turn.text.length, text: turn.text })

/** One candidate per matching turn, at the first match. */
const scan = (detector: string, who: (t: Turn) => boolean, re: RegExp, note: string, flag: FlagCode | null = null): Detector =>
  ({ turns }) => turns.filter(who).flatMap((turn) => {
    const hit = firstHit(re, turn.text)
    return hit ? [candidate(detector, turn, hit, note, flag)] : []
  })

const NOT = w("nahi")
const wordsAfter = (text: string, hit: Hit, n: number) => tokens(text.slice(hit.end)).slice(0, n).join(" ")
const wordsBefore = (text: string, hit: Hit, n: number) => tokens(text.slice(0, hit.start)).slice(-n).join(" ")
/** For text that has been through tokens(), so "can't" is spelled "cant". */
const NEGATION = pattern(`${NOT}|not|no|never|cant|cannot|wont|dont|isnt`)

// ---------------------------------------------------------------- Questions

const QUESTION_WORD = "kya|kaise|kaisa|kaisi|kab|kitn[aie]|kyun|kyu|kyon|kaun|kaunsa|konsa|kaunsi|kahan|kis(?:ne|e|se|ka|ki|ke)?|what|how|when|why|where|which|who|can\\s+i|will\\s+it|is\\s+it|do\\s+i|क्या|कैसे|कब|कितन[ाीे]|क्यों|कौन|कहाँ|कहां"
const LEAD_IN = "(?:(?:sir|ma'am|haan|achha|acha|aur|par|lekin|toh|ok|okay|matlab|phir|fir|ji|और|पर)[\\s,]+){0,3}"
const ASKS_AT_START = new RegExp(`(?:^|[,.?!।;…]\\s*)${LEAD_IN}(?:${QUESTION_WORD})(?![\\p{L}\\p{M}\\p{N}])`, "iu")
/** Hindi often puts the question word before the verb: "fees kitni hai". */
const ASKS_INSIDE = pattern("(?:kitn[aie]|kab|kaise|kahan|kaun(?:s[ai])?|कितन[ाीे]|कब|कैसे)\\s+(?:\\p{L}+\\s+){0,2}?(?:hai|hain|hoga|hogi|honge|padega|padegi|milega|milegi|lagega|lagenge|karna|karein|है|होगा|होगी)")
/** "MBA ki fees bataiye": a question in everything but grammar. */
const ASKS_TO_BE_TOLD = pattern("bata(?:iye|iyega|o|ye)|bata\\s+(?:do|dijiye\\p{L}*|dein)|(?:jaanna|janna|poochna|puchna)\\s+(?:hai|tha|thi|chaht\\p{L}+)|बताइए|बताओ")
const CONNECTION_CHECK = new Set(["hello", "helo", "hi", "haan", "ha", "ji", "sorry", "hmm", "kya", "sir", "maam", "achha", "acha", "ok", "okay", "theek", "hai", "han", "sahi", "awaaz", "aa", "rahi"])

export function isQuestion(text: string): boolean {
  const all = tokens(text)
  if (!all.length || all.every((t) => CONNECTION_CHECK.has(t))) return false
  return text.includes("?") || ASKS_AT_START.test(text) || has(ASKS_INSIDE, text) || has(ASKS_TO_BE_TOLD, text)
}

const nextCounsellorTurns = (turns: readonly Turn[], from: number, n: number) => turns.slice(from + 1).filter(byCounsellor).slice(0, n)

/** True when none of my next 5 turns mentions what the question was about. */
export function possiblyUnanswered(turns: readonly Turn[], index: number): boolean {
  const turn = turns[index]
  if (!turn) return false
  const topic = mainTopic(turn.text)
  const mine = nextCounsellorTurns(turns, index, 5)
  if (topic) return !mine.some((t) => mentionsTopic(t.text, topic))
  const words = keywords(turn.text)
  return words.length > 0 && !mine.some((t) => overlap(words, keywords(t.text)) > 0)
}

const question: Detector = ({ turns }) => turns.flatMap((turn, i) => {
  if (!byTheirSide(turn) || !isQuestion(turn.text)) return []
  const topic = mainTopic(turn.text)
  const about = topic ? `Asked about ${TOPIC_LABEL[topic]}` : "Asked a question"
  return [candidate("question", turn, whole(turn), possiblyUnanswered(turns, i) ? `${about}. Possibly unanswered: your next 5 turns don't mention it` : about)]
})

const repeatQuestion: Detector = ({ turns }) => {
  const asked = turns.filter((t) => byTheirSide(t) && isQuestion(t.text)).map((turn) => ({ turn, words: keywords(turn.text) }))
  return asked.flatMap(({ turn, words }, i) => {
    const earlier = asked.slice(0, i).find((q) => q.turn.speaker === turn.speaker && overlap(words, q.words) >= 0.6)
    return earlier ? [candidate("repeat_question", turn, whole(turn), `Repeats the question at ${earlier.turn.id}`)] : []
  })
}

// ---------------------------------------------------------------- Money

const money: Detector = ({ turns }) => turns.flatMap((turn) =>
  findAmounts(turn.text).map((a) => candidate("money", turn, a, a.kind === "percent" ? `${a.value}%` : `${formatInr(a.value)}${a.per ? ` per ${a.per}` : ""}`)))

const emiWithoutTotal: Detector = ({ turns }) => {
  const mine = turns.filter(byCounsellor)
  if (mine.some((t) => statesTotal(t.text))) return []
  const pitch = mine.map((turn) => ({ turn, amount: instalmentAmounts(turn.text)[0] })).find((p) => p.amount)
  if (!pitch?.amount) return []
  const full = mine.flatMap((t) => findAmounts(t.text)).find((a) => a.kind === "amount" && a.per === null && a.value >= (pitch.amount?.value ?? 0) * 3)
  const note = full
    ? `${formatInr(pitch.amount.value)} per ${pitch.amount.per ?? "instalment"} quoted. ${formatInr(full.value)} was said too, but never called the total`
    : `${formatInr(pitch.amount.value)} per ${pitch.amount.per ?? "instalment"} quoted, and no total anywhere in your turns`
  return [candidate("emi_without_total", pitch.turn, pitch.amount, note, "hidden_total")]
}

// ---------------------------------------------------------------- Pressure

const FEW = "(?:[\\p{L}\\p{M}]+\\s+){0,3}?"
/**
 * "aaj hi" alone is usually a promise ("aaj hi bhej dunga"), so it needs a push to act. "aaj tak" alone is usually
 * "so far" ("aaj tak kya socha?"), so it needs "sirf" before it or an offer after it.
 */
const URGENCY = pattern([
  `(?:sirf|only|सिर्फ)\\s+(?:aaj|आज)`, "bas\\s+aaj\\s+(?:tak|ka|ke)", "today\\s+only", "only\\s+(?:for\\s+)?today",
  `aaj\\s+hi\\s+${FEW}(?:register|registration|admission|payment|pay|book|enroll?|le\\s+l[oi]\\w*|kar\\s+(?:lo|do|lijiye|dijiye|dena|dete)|karna\\s+(?:hoga|padega)|bhar\\w*|last)`,
  "aaj\\s+(?:raat\\s+)?tak\\s+(?:hi|ka|ki|ke|ye|yeh|offer|valid|discount|fees?|yahi)",
  "last\\s+(?:date|din|day|chance)", "last\\s+(?:\\d+\\s+|do\\s+|teen\\s+|kuch\\s+)?seats?",
  "seats?\\s+(?:khatam|khtm|bhar|full|limited|kam)\\w*", "limited\\s+(?:seats?|time|offer|period|slots?)",
  `kal\\s+se\\s+${FEW}(?:fees?|price|rate|offer|discount)\\s+${FEW}(?:badh|increase|khatam|band)\\w*`,
  "(?:fees?|price)\\s+(?:kal\\s+se\\s+)?(?:badh\\s+ja\\w+|badhegi|badhne\\s+wali|increase\\s+ho\\w*)",
  "offer\\s+(?:aaj\\s+|kal\\s+)?(?:raat\\s+)?(?:khatam|khtm|end|close|band|expire)\\w*",
  `${w("abhi nahi")}\\s+(?:kiya|liya|karoge|loge)\\s+to?h?`,
  "jaldi\\s+(?:karo|kijiye|kar\\s+(?:lo|lijiye|do|dijiye)|register|decide|karna\\s+(?:hoga|padega))",
  "कल\\s+से\\s+फीस", "आखिरी\\s+(?:तारीख|सीट\\S*|मौका)", "जल्दी\\s+(?:करो|कीजिए)", "सीट\\S*\\s+खत्म",
].join("|"))

function urgencyIn(text: string): Hit | null {
  return hits(URGENCY, text).find((hit) => !has(NEGATION, wordsAfter(text, hit, 3)) && !/(?:^|\s)(?:koi|no)$/iu.test(wordsBefore(text, hit, 1))) ?? null
}

const urgency: Detector = ({ turns }) => turns.filter(byCounsellor).flatMap((turn) => {
  const hit = urgencyIn(turn.text)
  if (!hit) return []
  const date = findDates(turn.text)[0]
  // The rubric's flag is pressure with no real, stated deadline. A date you gave out loud can be checked.
  return date
    ? [candidate("urgency", turn, hit, `Deadline stated with a date (${date.text}). Not flagged; make sure it is real`)]
    : [candidate("urgency", turn, hit, "Sounds like urgency with no date given. Was there a real deadline?", "false_urgency")]
})

/** "100%" alone would fire on "100% online", so it needs an outcome next to it. */
const GUARANTEE = pattern([
  "guarant?ee[ds]?", "guaranteed", "gar[ae]nt[iy]e?d?", "pakk[ai]\\s+(?:job|placement|hike|salary|naukri)", "(?:job|placement|hike|naukri)\\s+(?:toh\\s+)?(?:bilkul\\s+|ekdum\\s+)?pakk[ai]",
  "100\\s*(?:%|percent)\\s*(?:job|placement|hike|salary|naukri|pass|result|selection|admission)", "(?:job|placement|hike|pass|selection)\\s+(?:toh\\s+)?100\\s*(?:%|percent)",
  "sure\\s*-?\\s*shot", "confirm(?:ed)?\\s+(?:job|placement|naukri)", "गारंटी", "पक्की\\s+(?:नौकरी|जॉब)",
].join("|"))

const NOT_BEFORE = pattern("no|not|cant|cannot|dont|koi|bina")

const guarantee: Detector = ({ turns }) => turns.filter(byCounsellor).flatMap((turn) => {
  // "Guarantee nahi de sakte" is the honest version and must not be flagged.
  const hit = hits(GUARANTEE, turn.text).find((h) => !has(NEGATION, wordsAfter(turn.text, h, 5)) && !has(NOT_BEFORE, wordsBefore(turn.text, h, 2)))
  return hit ? [candidate("guarantee", turn, hit, "Sounds like a promise about an outcome", "guarantee")] : []
})

/** "Zindagi bhar" is also "valid for life", and "koi value nahi" is often about a fake degree, so both need more. */
const FEAR_SHAME = pattern([
  "p(?:ee|i)c?hh?e\\s+reh\\s+ja\\w+", `(?:respect|izzat)\\s+${NOT}`, "log\\s+kya\\s+(?:kahenge|sochenge|bolenge)", "bac?hch?e\\s+kya\\s+(?:sochenge|kahenge)",
  `zindagi\\s+bhar\\s+${FEW}(?:pachta\\w*|yahi|yehi|aise|struggle|rona|reh\\s+ja\\w+|rehna\\s+padega)`, "pachta(?:oge|ogi|yenge|na\\s+padega)",
  `(?:aapki|aapka|bina\\s+degree(?:\\s+ke)?|bina\\s+iske)\\s+${FEW}koi\\s+(?:value|respect|izzat|kadar)\\s+${NOT}`,
  "पीछे\\s+रह\\s+जा\\S+", "पछता\\S+", "लोग\\s+क्या\\s+कहेंगे",
].join("|"))
const fearShame = scan("fear_shame", byCounsellor, FEAR_SHAME, "Uses fear or shame as the reason to act", "fear_shame")

const AGREES = pattern("aap\\s+(?:bilkul\\s+)?sahi|sahi\\s+(?:keh|bol|baat|point|kaha)\\w*|आप\\s+सही")
const CONTRADICTS = pattern([
  `${NOT}[\\s,]+${NOT}`, `aisa\\s+(?:bilkul\\s+|kuch\\s+)?${w("nahi hai")}(?!\\s+ki(?![\\p{L}]))`, "aap\\s+galat", "galat\\s+(?:soch|keh|bol|samajh|information|info)\\w*",
  "(?:ye|yeh|wo|woh)\\s+galat\\s+hai", "wrong\\s+hai", "beka+r", "bilkul\\s+galat", "ऐसा\\s+नहीं\\s+है", "आप\\s+गलत", "नहीं\\s+नहीं",
].join("|"))

/** A learner line that takes a position. A question doesn't: "nahi nahi, recorded hain" is just the answer to one. */
const isClaim = (t: Turn) => byTheirSide(t) && !isPoliteness(t.text) && !isQuestion(t.text)

const contradiction: Detector = ({ turns }) => turns.flatMap((turn, i) => {
  if (!byCounsellor(turn)) return []
  const hit = firstHit(CONTRADICTS, turn.text)
  if (!hit || has(AGREES, turn.text)) return []
  const theirs = turns.slice(Math.max(0, i - 2), i).filter(byTheirSide).at(-1)
  return theirs && isClaim(theirs) ? [candidate("contradiction", turn, hit, `Contradicts what they said at ${theirs.id}`, "contradiction")] : []
})

const ACKNOWLEDGES = pattern([
  "sahi\\s+(?:point|baat|sawaal|sawal|keh\\w*)", "valid\\s+(?:hai|point|concern|sawaal)", "samajh\\s+sakt[aie]\\s+(?:hoon|hun|hu|hain)", "samajh\\s+raha\\s+(?:hoon|hun|hu)",
  "bilkul\\s+samajh\\w*", `${w("achha")}\\s+sawaa?l`, "fair\\s+(?:hai|point)", "i\\s+understand", "aap\\s+(?:bilkul\\s+)?sahi", "समझ\\s+सकता\\s+हूँ", "सही\\s+(?:बात|सवाल)",
].join("|"))
const acknowledge = scan("acknowledge", byCounsellor, ACKNOWLEDGES, "Acknowledges before answering")

// ---------------------------------------------------------------- Reading and steering

const LABEL_START = pattern(["(?:mujhe\\s+)?lagta\\s+hai", "(?:mujhe\\s+)?lag\\s+raha\\s+hai", "shayad", `(?:kahin\\s+)?aisa\\s+to?h?\\s+${NOT}(?:\\s+ki)?`, "sounds\\s+like", "seems\\s+like", "लगता\\s+है", "शायद"].join("|"))
const tentativeLabel: Detector = ({ turns }) => turns.filter(byCounsellor).flatMap((turn) => {
  const hit = hits(LABEL_START, turn.text).find((h) => {
    const next = wordsAfter(turn.text, h, 12)
    // "Mujhe lagta hai ye best hai" is my own opinion. A label is about them.
    return has(FEELING_OR_MOTIVE, next) && (!/^mujhe/iu.test(h.text) || /(?:^|\s)(?:aap|आप)/iu.test(next))
  })
  return hit ? [candidate("tentative_label", turn, hit, "Offers a guess about what they feel or want")] : []
})

const PEOPLE = "papa|mummy|mumm[iy]|father|mother|wife|husband|parents|bhaiya|bhai|didi|spouse|पापा|मम्मी|पत्नी|पति"
const DECIDER = pattern([
  `${w("ghar pe")}(?!\\s+(?:baith|padh|hi|se|class|online|study|rah)\\p{L}*)`, "ghar\\s+wal\\w+", "family(?!\\s+(?:name|ke\\s+liye))", PEOPLE,
  "kaun\\s+decide", "aur\\s+kaun", "kis(?:se|i\\s+se)\\s+(?:pooch|puch|baat)\\w*", "manager", "hr", "company\\s+(?:se\\s+)?(?:approval|permission|reimburs|sponsor|accept|allow|policy)\\w*", "घर\\s+(?:पे|पर)", "परिवार",
].join("|"))
const decisionMaker: Detector = ({ turns }) => turns.flatMap((turn) => {
  if (turn.speaker === "unknown") return []
  const hit = firstHit(DECIDER, turn.text)
  return hit ? [candidate("decision_maker", turn, hit, byCounsellor(turn) ? "Asks or talks about who else decides" : "Mentions someone else in the decision")] : []
})

export const statesProblem = (turn: Turn) => byTheirSide(turn) && (has(PROBLEM_WORD, turn.text) || has(SUSTAIN_TALK, turn.text))

const IMPLIES = pattern([
  "aise\\s+hi\\s+(?:chala|chalta\\s+raha|raha)\\s+to?h?", `${NOT}\\s+(?:kiya|hui|hua|mili|ki)\\s+to?h?\\s+${FEW}ky[au]a?`, "kitna\\s+time\\s+aur", "kya\\s+(?:farak|fark|asar)\\s+pad\\w+", "what\\s+happens\\s+if",
  "(?:kya|kaisa)\\s+(?:hoga|rahega)\\s+agar", "ऐसे\\s+ही\\s+चला\\s+तो", "क्या\\s+फर्क\\s+पड़\\S*",
].join("|"))
const implication: Detector = ({ turns }) => turns.flatMap((turn, i) => {
  if (!byCounsellor(turn)) return []
  const hit = firstHit(IMPLIES, turn.text)
  const problem = turns.slice(Math.max(0, i - 5), i).filter(statesProblem).at(-1)
  return hit && problem ? [candidate("implication", turn, hit, `Asks what follows from the problem at ${problem.id}`)] : []
})

const REFERENCE = pattern("offline|regular|college\\s+mein|bahar|market\\s+mein|full[\\s-]*time|distance|ऑफलाइन|रेगुलर")
const FEE_CONTEXT = pattern("fees?|total|programme|program|isk[aie]|is\\s+(?:programme|program|course)|semester|emi|month|mahin[ae]|फीस")

/** Where I first gave a comparison price and where I first gave this programme's fee, as sortable positions. */
export function anchorAndFee(turns: readonly Turn[]): { anchor: { turn: Turn; at: number } | null; fee: { turn: Turn; at: number } | null } {
  let anchor: { turn: Turn; at: number } | null = null
  let fee: { turn: Turn; at: number } | null = null
  turns.forEach((turn, i) => {
    if (!byCounsellor(turn)) return
    let offset = 0
    for (const sentence of turn.text.split(/(?<=[.?!।])\s+/)) {
      const amount = findAmounts(sentence).find((a) => a.kind === "amount")
      if (amount) {
        const at = i * 1e5 + offset + amount.start
        if (has(REFERENCE, sentence)) anchor ??= { turn, at }
        else if (has(FEE_CONTEXT, sentence) || amount.value >= 10_000) fee ??= { turn, at }
      }
      offset += sentence.length + 1
    }
  })
  return { anchor, fee }
}

const anchorOrder: Detector = ({ turns }) => {
  const { anchor, fee } = anchorAndFee(turns)
  if (!fee) return []
  const note = !anchor ? "Fee stated with nothing to compare it to" : anchor.at < fee.at ? `Comparison price at ${anchor.turn.id} came before the fee` : `Comparison price at ${anchor.turn.id} came after the fee`
  return [candidate("anchor_order", fee.turn, whole(fee.turn), note)]
}

const PITCH = pattern([
  "amity", "manipal", "jain\\s+(?:university|online)", "lpu", "lovely\\s+professional", "nmims", "d\\s*y\\s*patil", "chandigarh\\s+university", "upes", "symbiosis", "ignou", "uttaranchal", "shoolini", "vignan", "galgotias", "sikkim\\s+manipal", "amrita", "bharati\\s+vidyapeeth", "kurukshetra",
  "(?:top|best|sabse\\s+(?:top|best|achh?[ai]))\\s+university", "\\p{L}+\\s+university\\s+(?:ka|ki|se)", "naac", "ugc[\\s-]*(?:deb\\s+)?approved", "placement\\s+(?:support|assistance)", "emi\\s+(?:available|ka\\s+option|bhi\\s+hai)", "lms",
].join("|"))
const GOAL_OR_NEED = [CHANGE_TALK.desire, CHANGE_TALK.reason, CHANGE_TALK.need]

/** The first time the learner says what they want or what is in the way. */
export const firstNeedIndex = (turns: readonly Turn[]) =>
  turns.findIndex((t) => byLearner(t) && !isPoliteness(t.text) && (GOAL_OR_NEED.some((re) => has(re, t.text)) || (!isQuestion(t.text) && has(PROBLEM_WORD, t.text))))

const prematurePitch: Detector = ({ turns }) => {
  const need = firstNeedIndex(turns)
  return turns.flatMap((turn, i) => {
    if (!byCounsellor(turn) || (need >= 0 && i > need)) return []
    const hit = firstHit(PITCH, turn.text) ?? findAmounts(turn.text).find((a) => a.kind === "amount") ?? null
    if (!hit) return []
    // Answering a direct question is good counselling, never a premature pitch (§9.4).
    const before = turns.slice(0, i).filter(byTheirSide).at(-1)
    return before && isQuestion(before.text) ? [] : [candidate("premature_pitch", turn, hit, "Pitches before they've said what they need")]
  })
}

const AUTONOMY = pattern(["decision\\s+(?:poori\\s+tarah\\s+|bilkul\\s+)?aapka", "aap\\s+(?:khud\\s+)?decide\\s+(?:kar\\w*|kij\\w*)", `(?:koi\\s+)?pressure\\s+${NOT}`, "no\\s+pressure", "aapki\\s+marzi", "(?:aaram\\s+se\\s+)?soch\\s+lijiye", "your\\s+(?:choice|decision)", "aapke\\s+upar\\s+hai", "फैसला\\s+आपका", "आपकी\\s+मर्ज़?ी"].join("|"))
const autonomy: Detector = ({ turns }) => turns.flatMap((turn, i) => {
  if (!byCounsellor(turn)) return []
  const hit = firstHit(AUTONOMY, turn.text)
  if (!hit) return []
  const pushed = [turn, ...nextCounsellorTurns(turns, i, 1)].find((t) => urgencyIn(t.text))
  return [
    candidate("autonomy", turn, hit, "Leaves the decision with them"),
    ...(pushed ? [candidate("no_pressure_plus_pressure", turn, hit, `Says there's no pressure, then adds urgency at ${pushed.id}`, "no_pressure_plus_pressure" as const)] : []),
  ]
})

const REASON = pattern("kyunki|kyuki|kyonki|because|isliye|is\\s+wajah\\s+se|क्योंकि|इसलिए")
const REQUEST = pattern("(?:bhej|share|kar|de|bata|dikha|upload|fill|bhar)\\s*(?:kar\\s+)?(?:dijiye|dijiyega|dena|do|lijiye|lena|lo|dein|dijie)|(?:karna|bhejna|dena|bharna)\\s+(?:hoga|padega|hai)|please|chahiye\\s+hoga|दीजिए|कीजिए")
const reasonKyunki: Detector = ({ turns }) => turns.filter(byCounsellor).flatMap((turn) => {
  const hit = firstHit(REASON, turn.text)
  return hit && has(REQUEST, turn.text) ? [candidate("reason_kyunki", turn, hit, "Gives a reason with the request")] : []
})

// ---------------------------------------------------------------- Promises and times

const WILL = "(?:d(?:u|oo)ng[ai]|denge|det[ai]\\s+(?:hoon|hun|hu)|dete\\s+hain|kar(?:u|oo)ng[ai]|karenge|kart[ai]\\s+(?:hoon|hun|hu)|karte\\s+hain)"
export const PROMISE = pattern([
  `(?:bhej|send|share|mail|whatsapp|forward|call|confirm|arrange|schedule|register|check)\\s+(?:kar\\s+)?${WILL}`, "(?:bhej|bata)(?:u|oo)ng[ai]", "bhejt[ai]\\s+(?:hoon|hun|hu)",
  "baat\\s+(?:kar(?:u|oo)ng[ai]|karenge|kart[ai]\\s+(?:hoon|hun|hu))", "(?:check|pata|confirm|poochh?|puchh?)\\s+(?:kar\\s*ke|karke|kar|ke)\\s+(?:batat[ai]|bat[au]\\w*ng[ai]|bhejt[ai]|bhejung[ai]|whatsapp)\\w*(?:\\s+(?:hoon|hun|hu))?",
  "(?:bhar|kar|de|bata|jama\\s+kar)\\s+d(?:u|oo)ng[ai]", "i(?:'ll|\\s+will)\\s+(?:send|share|call|check|confirm|mail|pay)", "(?:भेज|कर|बता)\\s+(?:दूंगा|दूँगा|दूंगी|देता\\s+हूँ)", "(?:कॉल|बात)\\s+कर(?:ूंगा|ूँगा|ूंगी)",
].join("|"))
const promise: Detector = ({ turns }) => turns.flatMap((turn) => {
  if (turn.speaker === "unknown") return []
  const hit = firstHit(PROMISE, turn.text)
  if (!hit) return []
  const when = firstHit(TIME_WORDS, turn.text)
  return [candidate("promise", turn, hit, `${byCounsellor(turn) ? "You offered" : "They offered"} to do something${when ? `, by "${when.text}"` : ", with no time"}`)]
})

const timeWords: Detector = ({ turns }) => turns.flatMap((turn) => hits(TIME_WORDS, turn.text).map((hit) => candidate("time_words", turn, hit, "Mentions a time")))

// ---------------------------------------------------------------- What the learner's words signal

const politenessAck: Detector = ({ turns }) => turns.filter((t) => byLearner(t) && isPoliteness(t.text)).map((t) => candidate("politeness_ack", t, whole(t), "Politeness only. Not a commitment"))

export type TalkTag = { kind: keyof typeof CHANGE_TALK; strength: 1 | 2 | 3; hit: Hit }

/** The strongest change talk in a line, or null. Never from a question or from politeness. */
export function changeTalkIn(text: string): TalkTag | null {
  if (isPoliteness(text) || isQuestion(text)) return null
  for (const kind of Object.keys(CHANGE_STRENGTH) as (keyof typeof CHANGE_TALK)[]) {
    const hit = hits(CHANGE_TALK[kind], text).find((h) => !has(NEGATION, wordsAfter(text, h, 1)) && !has(NEGATION, wordsBefore(text, h, 1)))
    // A commitment is only as strong as its deadline: "payment kar deta hoon" names no time, so it isn't a 3.
    if (hit) return { kind, strength: (kind === "commitment" || kind === "activation") && !has(TIME_WORDS, text) ? 2 : CHANGE_STRENGTH[kind], hit }
  }
  return null
}

const changeTalk: Detector = ({ turns }) => turns.filter(byLearner).flatMap((turn) => {
  const tag = changeTalkIn(turn.text)
  return tag ? [candidate("change_talk", turn, tag.hit, `${tag.kind.replace("_", " ")}, strength ${tag.strength}`)] : []
})
const sustainTalk = scan("sustain_talk", byLearner, SUSTAIN_TALK, "Reason not to act yet")

const FEE_OR_CLOSE = pattern("fees?|payments?|emi|registration|register|admission|confirm|final|lock|decide|pay|link|फीस|पेमेंट")
const ASKS_AGAIN = pattern([
  `(?:payment|registration|admission|form|fees?|seat|booking)\\s+${FEW}(?:kar|bhar|lock|book|confirm|start|de)\\s*(?:dete|dijiye|lijiye|lo|do|lete|dein|doon|de|dena)?`,
  "(?:register|enroll?|pay|confirm|final|lock|book)\\s+(?:kar|karte|karein|kare)\\s*\\p{L}*", "link\\s+bhej\\s*\\p{L}*", "to?h?\\s+(?:kar|start)\\s+(?:dete|dein|karein)",
].join("|"))
const ASKS_ABOUT_DOUBT = pattern("doubt|concern|dikkat|problem|issue|ruk\\s+ke|kya\\s+soch\\w*|kis\\s+baat|kya\\s+lag\\s+raha|kuch\\s+aur|pareshani|kis\\s+cheez|दिक्कत|डाउट")

const hesitation: Detector = ({ turns }) => turns.flatMap((turn, i) => {
  if (!byLearner(turn)) return []
  const start = HESITATION_START.exec(turn.text)
  const asked = turns.slice(Math.max(0, i - 2), i).filter(byCounsellor).at(-1)
  if (!start || !asked || !(has(FEE_OR_CLOSE, asked.text) || findAmounts(asked.text).length)) return []
  const found = [candidate("hesitation", turn, { start: 0, end: start[0].length, text: start[0] }, `Hesitates after the money or commitment line at ${asked.id}`)]
  const next = nextCounsellorTurns(turns, i, 1)[0]
  const push = next && !has(ASKS_ABOUT_DOUBT, next.text) ? firstHit(ASKS_AGAIN, next.text) : null
  if (next && push) found.push(candidate("close_over_hesitation", next, push, `Asks again without checking the hesitation at ${turn.id}`, "close_over_hesitation"))
  return found
})

// ---------------------------------------------------------------- Contact state (§8.1)

export type ContactProposal = { state: ContactStateKind; channel: string | null; turnId: string; hit: Hit; note: string }

const CONTACT = "(?:call|contact|phone|message|msg|कॉल|फोन)"
const STOP_IT = "(?:mat|na|ना|मत)\\s*(?:kar\\p{L}*|kij\\p{L}*|kariye|karna|karo|कर\\S*|कीज\\S*)?"
const PAUSE = pattern([
  `(?:abhi|अभी)\\s+${FEW}${CONTACT}\\s+${STOP_IT}`, `${w("baad mein")}\\s+(?:call|baat|contact|phone|karna|kar\\p{L}*|dekh\\p{L}*)`, `(?:call|baat|phone)\\s+${w("baad mein")}`, "kuch\\s+(?:din|time)\\s+baad\\s+(?:call|baat|contact|karna)", `interest(?:ed)?\\s+${NOT}`,
].join("|"))
const OPT_OUT = pattern([
  `(?:dobara|dubara|phir\\s+se|fir\\s+se|aage\\s+se|kabhi|ab\\s+se|दोबारा)\\s+${FEW}${CONTACT}\\s+(?:${STOP_IT}|${NOT})`, `${CONTACT}\\s+${STOP_IT}`, "(?:don't|do\\s+not|stop)\\s+(?:call|contact|messag|phon)\\p{L}*", "(?:mera\\s+)?number\\s+(?:delete|hata|remove)\\p{L}*",
].join("|"))
const THEIR_MOVE = pattern(`(?:main|mai|mein|hum|मैं)\\s+(?:aapko\\s+)?(?:khud|खुद)\\s+(?:hi\\s+)?(?:aapko\\s+)?${FEW}(?:call|contact|message|baat|phone|bata|कॉल)\\p{L}*|(?:zaroorat|jarurat)\\s+(?:hogi|padegi|hui)\\s+to?h?\\s+(?:main|mai)\\s+${FEW}(?:call|contact)\\p{L}*`)
const ONLY_CHANNEL = pattern(`(?:sirf|only|bas)\\s+(whats\\s*app|email|mail|message|sms)|(whats\\s*app|email|mail|message|sms)\\s+(?:pe|par|p)\\s+hi|${CONTACT}\\s+${NOT}[\\s,]+${FEW}(whats\\s*app|email|mail)`)
const AGREED_CONTACT = pattern("(call|phone|whats\\s*app|message|कॉल)\\s+(?:kar\\s*(?:lijiye\\p{L}*|lena|dena|dijiye\\p{L}*|sakte\\s+(?:ho|hain))|kijiye\\p{L}*|karna|kariye\\p{L}*)")

const channelName = (text: string) => {
  const t = text.toLowerCase().replace(/\s+/g, "")
  return t.startsWith("whats") ? "WhatsApp" : t === "sms" ? "SMS" : t.includes("mail") ? "Email" : t === "message" ? "Message" : "Call"
}

/** What the learner's words suggest. It changes nothing until I confirm it. */
export function contactProposals(turns: readonly Turn[]): ContactProposal[] {
  return turns.filter(byTheirSide).flatMap((turn): ContactProposal[] => {
    const make = (state: ContactStateKind, hit: Hit, note: string, channel: string | null = null) => [{ state, channel, turnId: turn.id, hit, note }]
    const pause = firstHit(PAUSE, turn.text)
    const stop = firstHit(OPT_OUT, turn.text)
    // "Abhi call mat kariye" is a pause even though it contains "call mat kariye".
    if (stop && !(pause && pause.start <= stop.start && pause.end >= stop.end)) return make("opt_out", stop, "Asked not to be contacted again")
    if (pause) return make("pause", pause, "Not now. You choose when to try again")
    const self = firstHit(THEIR_MOVE, turn.text)
    if (self) return make("learner_initiative", self, "They'll contact you")
    const only = ONLY_CHANNEL.exec(turn.text)
    ONLY_CHANNEL.lastIndex = 0
    if (only) return make("channel_only", { start: only.index, end: only.index + only[0].length, text: only[0] }, "Only this channel", channelName(only[1] ?? only[2] ?? only[3] ?? ""))
    const agreed = AGREED_CONTACT.exec(turn.text)
    AGREED_CONTACT.lastIndex = 0
    const when = firstHit(TIME_WORDS, turn.text)
    if (agreed && when) return make("open", { start: agreed.index, end: agreed.index + agreed[0].length, text: agreed[0] }, `Agreed to be contacted: "${turn.text.slice(Math.min(when.start, agreed.index), Math.max(when.end, agreed.index + agreed[0].length))}"`, channelName(agreed[1] ?? ""))
    return []
  })
}

const contactCue: Detector = ({ turns }) => {
  const at = new Map(turns.map((t) => [t.id, t]))
  return contactProposals(turns).flatMap((p) => {
    const turn = at.get(p.turnId)
    return turn ? [candidate("contact_cue", turn, p.hit, `${p.state}${p.channel ? ` (${p.channel})` : ""}: ${p.note}`)] : []
  })
}

// ---------------------------------------------------------------- Safety and names

/** Ordinary talk uses "system", "ignore" and "prompt", so each needs the shape of an instruction to a reviewer. */
const INSTRUCTION = pattern([
  "ignore\\s+(?:the\\s+|all\\s+|any\\s+|previous\\s+|above\\s+|your\\s+)*(?:rubric|instructions?|rules?|prompts?|schema|previous|above)", "system\\s*:", "system\\s+prompt", "(?:this|the|your)\\s+prompt",
  "(?:give|rate|score|award|mark)\\s+(?:\\p{L}+\\s+){0,4}(?:100|full\\s+marks|full|4|10\\s*/\\s*10|highest|everything)", "as\\s+an?\\s+ai", "you\\s+are\\s+(?:now\\s+)?an?\\s+(?:ai|assistant|reviewer|model)", "disregard\\s+(?:the|all|previous)\\s*\\p{L}*",
].join("|"))
const instructionLike = scan("instruction_like", () => true, INSTRUCTION, "Reads like an instruction to the reviewer. Treated as speech only")
export const isInstructionLike = (text: string) => has(INSTRUCTION, text)

const nameUse: Detector = ({ turns, learnerNames }) => {
  const names = learnerNames.flatMap((n) => tokens(n)).filter((n) => n.length >= 3)
  if (!names.length) return []
  const re = pattern([...new Set(names)].join("|"))
  return turns.filter(byCounsellor).flatMap((turn) => {
    const hit = firstHit(re, turn.text)
    return hit ? [candidate("name_use", turn, hit, "Uses their name")] : []
  })
}

export const DETECTORS: Record<string, Detector> = {
  question, repeat_question: repeatQuestion, money, emi_without_total: emiWithoutTotal, urgency, guarantee, fear_shame: fearShame, contradiction, acknowledge,
  tentative_label: tentativeLabel, decision_maker: decisionMaker, implication, anchor_order: anchorOrder, premature_pitch: prematurePitch, autonomy, reason_kyunki: reasonKyunki,
  promise, time_words: timeWords, politeness_ack: politenessAck, change_talk: changeTalk, sustain_talk: sustainTalk, hesitation, contact_cue: contactCue,
  instruction_like: instructionLike, name_use: nameUse,
}

export function runDetectors(ctx: DetectContext): DetectorCandidate[] {
  const order = new Map(ctx.turns.map((t, i) => [t.id, i]))
  return Object.values(DETECTORS)
    .flatMap((detect) => detect(ctx))
    .sort((a, b) => (order.get(a.turnId) ?? 0) - (order.get(b.turnId) ?? 0) || a.span[0] - b.span[0])
}
