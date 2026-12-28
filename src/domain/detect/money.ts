/**
 * Reads amounts and percentages in Hinglish, so "50k", "50,000" and "pachaas hazaar" compare as equal (§7.1.5).
 *
 * Number words are ambiguous in Roman Hindi: "saath" is 60 and also "with", "do" is 2 and also "give". A number
 * word therefore only counts when a size (sau, hazaar, lakh) or a unit (percent, rupaye) follows it.
 */
import { hits, pattern } from "./match"

export type Amount = {
  kind: "amount" | "percent"
  /** Rupees, or percentage points. */
  value: number
  /** The top of a range such as "6-10 lakh". */
  high: number | null
  start: number
  end: number
  text: string
  per: "month" | "semester" | "year" | null
}

const UNITS: Record<string, number> = {
  ek: 1, do: 2, teen: 3, chaar: 4, char: 4, paanch: 5, panch: 5, chhe: 6, chhah: 6, chah: 6, che: 6, saat: 7, aath: 8, ath: 8, nau: 9, das: 10,
  gyarah: 11, gyara: 11, barah: 12, bara: 12, terah: 13, chaudah: 14, pandrah: 15, pandra: 15, solah: 16, sola: 16, satrah: 17, atharah: 18, unnees: 19, unnis: 19,
  bees: 20, bis: 20, pachees: 25, pachis: 25, tees: 30, tis: 30, paintees: 35, paintis: 35, chaalis: 40, chalis: 40, paintalis: 45, pachaas: 50, pachas: 50,
  pachpan: 55, saath: 60, sath: 60, paisath: 65, sattar: 70, pachhattar: 75, pachattar: 75, assi: 80, pachasi: 85, nabbe: 90, pachanve: 95,
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50,
  sixty: 60, seventy: 70, eighty: 80, ninety: 90,
  एक: 1, दो: 2, तीन: 3, चार: 4, पांच: 5, पाँच: 5, छह: 6, सात: 7, आठ: 8, नौ: 9, दस: 10, बारह: 12, पंद्रह: 15, बीस: 20, पच्चीस: 25, तीस: 30, चालीस: 40, पचास: 50, साठ: 60, सत्तर: 70, अस्सी: 80, नब्बे: 90,
}

const SIZES: Record<string, number> = {
  sau: 100, hundred: 100, hazaar: 1e3, hazar: 1e3, hajaar: 1e3, hajar: 1e3, thousand: 1e3, k: 1e3, lakh: 1e5, lakhs: 1e5, lac: 1e5, lacs: 1e5, laakh: 1e5,
  crore: 1e7, crores: 1e7, karod: 1e7, सौ: 100, हज़ार: 1e3, हजार: 1e3, लाख: 1e5, करोड़: 1e7,
}

/** "sava lakh" = 1.25 lakh. These replace the number. */
const FRACTIONS: Record<string, number> = { sava: 1.25, dedh: 1.5, dhai: 2.5, adhai: 2.5, sawa: 1.25, सवा: 1.25, डेढ़: 1.5, ढाई: 2.5 }
/** "sadhe teen lakh" = 3.5 lakh. These adjust the number after them. */
const SHIFTS: Record<string, number> = { sadhe: 0.5, saadhe: 0.5, saade: 0.5, paune: -0.25, साढ़े: 0.5, पौने: -0.25 }

const alt = (o: Record<string, unknown>) => Object.keys(o).sort((a, b) => b.length - a.length).join("|")

const DIGITS = "\\d{1,3}(?:,\\d{2,3})+(?:\\.\\d+)?|\\d+(?:\\.\\d+)?"
const CURRENCY = "₹|rs\\.?|inr|रु\\.?"
const RUPEES = "rs\\.?|rupees?|rupaye|rupay|rupaiya|rupiya|रुपये|रुपए|रूपये"
const NUMBER = `(?:(?:${alt(SHIFTS)})\\s+)?(?:${DIGITS}|${alt(UNITS)})`
/** One piece such as "1.2 lakh", "bees hazaar", "dedh lakh", "30-30 hazaar" or "50k". */
const PIECE = `(?:(?:${NUMBER})(?:\\s*-\\s*(?:${DIGITS}))?\\s*|(?:${alt(FRACTIONS)})\\s+)(?:${alt(SIZES)})`

const SIZED = pattern(`(?:(?:${CURRENCY})\\s*)?${PIECE}(?:\\s+${PIECE})*(?:\\s*(?:${RUPEES}))?`)
const MARKED = pattern(`(?:${CURRENCY})\\s*(?:${DIGITS})(?:\\s*/-)?|(?:${DIGITS}|(?:${alt(UNITS)}))\\s*(?:${RUPEES})`)
/** ₹ is not a letter, so the shared left edge doesn't stop it; this catches "₹4,999" on its own. */
const SYMBOL = /₹\s*(?:\d{1,3}(?:,\d{2,3})+|\d+)(?:\.\d+)?/gu
const GROUPED = pattern("\\d{1,3}(?:,\\d{2,3})+")
const PLAIN = pattern("\\d{4,7}")
const PERCENT = pattern(`(?:${DIGITS}|${alt(UNITS)}|sau)\\s*(?:%|percent|per\\s*cent|pratishat|प्रतिशत)`)
const PERCENT_SIGN = /(?<![\d.,])\d+(?:\.\d+)?\s*%/gu

const PER: [RegExp, NonNullable<Amount["per"]>][] = [
  [/^\s*(?:\/|per|har|every|ek|a|\s)*\s*(?:month|mahin[ae]|monthly|mahina|महीन)/iu, "month"],
  [/^\s*(?:\/|per|har|every|ek|a|\s)*\s*(?:sem(?:ester)?s?|सेमेस्टर)(?![\p{L}])/iu, "semester"],
  [/^\s*(?:\/|per|har|every|ek|a|\s)*\s*(?:year|saal|annum|yearly|annually|साल)/iu, "year"],
]

const number = (text: string) => Number(text.replace(/,/g, ""))

function pieceValue(piece: string): number {
  const lower = piece.toLowerCase()
  const size = new RegExp(`(${alt(SIZES)})\\s*$`, "iu").exec(lower)?.[1]
  const scale = size ? (SIZES[size] ?? 1) : 1
  const fraction = new RegExp(`^\\s*(${alt(FRACTIONS)})\\s`, "iu").exec(lower)?.[1]
  if (fraction) return (FRACTIONS[fraction] ?? 0) * scale
  const shift = new RegExp(`^\\s*(${alt(SHIFTS)})\\s`, "iu").exec(lower)?.[1]
  const rest = shift ? lower.trim().slice(shift.length) : lower
  const digits = new RegExp(`(${DIGITS})`, "u").exec(rest)?.[1]
  const word = new RegExp(`(${alt(UNITS)})(?![\\p{L}\\p{M}])`, "iu").exec(rest)?.[1]
  const base = digits ? number(digits) : word ? (UNITS[word] ?? 0) : 0
  // Rounded because 1.2 × 100000 is 119999.99999999999 in floating point.
  return Math.round((base + (shift ? (SHIFTS[shift] ?? 0) : 0)) * scale)
}

function sizedValue(text: string): number {
  return hits(new RegExp(PIECE, "giu"), text).reduce((sum, piece) => sum + pieceValue(piece.text), 0)
}

/** "6-10 lakh" is a range; "30-30 hazaar" means 30,000 each. */
function rangeTop(text: string, low: number): number | null {
  const m = new RegExp(`(${DIGITS})\\s*-\\s*(${DIGITS})\\s*(${alt(SIZES)})`, "iu").exec(text)
  const high = m?.[2] && m[3] ? Math.round(number(m[2]) * (SIZES[m[3].toLowerCase()] ?? 1)) : null
  return high !== null && high > low ? high : null
}

function plainValue(text: string): number {
  const digits = /\d[\d,]*(?:\.\d+)?/.exec(text)?.[0]
  if (digits) return number(digits)
  const word = new RegExp(`(${alt(UNITS)})`, "iu").exec(text.toLowerCase())?.[1]
  return word ? (UNITS[word] ?? 0) : /sau/iu.test(text) ? 100 : 0
}

const looksLikeYear = (n: number) => n >= 1950 && n <= 2100

export function findAmounts(text: string): Amount[] {
  const found: Amount[] = []
  const free = (start: number, end: number) => !found.some((a) => start < a.end && end > a.start)
  const add = (kind: Amount["kind"], value: number, hit: { start: number; end: number; text: string }) => {
    if (!(value > 0 || (kind === "percent" && value === 0)) || !free(hit.start, hit.end)) return
    const after = text.slice(hit.end, hit.end + 24)
    const before = text.slice(Math.max(0, hit.start - 22), hit.start)
    const per = PER.find(([re]) => re.test(after))?.[1]
      ?? (/(?:monthly|per month|emi)\W*$/iu.test(before) ? "month" : /(?:per sem(?:ester)?|semester (?:fees?|ka|ki))\W*$/iu.test(before) ? "semester" : null)
    found.push({ kind, value, high: rangeTop(hit.text, value), ...hit, per: kind === "amount" ? per : null })
  }

  for (const hit of [...hits(PERCENT, text), ...hits(PERCENT_SIGN, text)]) add("percent", plainValue(hit.text), hit)
  for (const hit of hits(SIZED, text)) add("amount", sizedValue(hit.text), hit)
  for (const hit of [...hits(SYMBOL, text), ...hits(MARKED, text), ...hits(GROUPED, text)]) add("amount", plainValue(hit.text), hit)
  for (const hit of hits(PLAIN, text)) {
    const value = plainValue(hit.text)
    // "2026" is a year, and 5-digit codes such as pin codes are rare enough here to accept.
    if (!looksLikeYear(value)) add("amount", value, hit)
  }
  return found.sort((a, b) => a.start - b.start)
}

export const formatInr = (value: number) => `₹${value.toLocaleString("en-IN")}`

const TOTAL_WORD = pattern("total|kul|poor[aie]|pur[aie]|overall|complete|sab\\s+mila\\s*(?:ke|kar)|टोटल|कुल|पूर[ाीे]")

/** A counsellor line that states the whole fee: "total" (or a word like it) in the same sentence as an amount. */
export function statesTotal(text: string): boolean {
  return text.split(/(?<=[.?!।])\s+/).some((sentence) =>
    hits(TOTAL_WORD, sentence).some((t) =>
      findAmounts(sentence).some((a) => a.kind === "amount" && a.per === null && Math.min(Math.abs(a.start - t.end), Math.abs(t.start - a.end)) <= 40)))
}

const INSTALMENT_WORD = pattern("emi|emis|installments?|instalments?|kist|kisht|monthly|per\\s+month|mahin[ae]\\s+k[aie]|per\\s+sem(?:ester)?|हर\\s+महीने|किस्त")

/** Amounts quoted per month or per semester, or as an EMI. */
export function instalmentAmounts(text: string): Amount[] {
  const says = hits(INSTALMENT_WORD, text).length > 0
  return findAmounts(text).filter((a) => a.kind === "amount" && (a.per === "month" || a.per === "semester" || (says && a.per === null && !statesTotal(text))))
}
