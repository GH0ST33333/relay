/**
 * §6.5. Hides personal details in text before it can be copied for Gemini. When in doubt it hides too much: a hidden
 * roll number costs nothing, a phone number that slips through can't be called back.
 */
import type { Learner, RedactionToken, Turn } from "../types"
import { quoteInText } from "../validate/quotes"
import { STOP_WORDS } from "../detect/lexicon"
import { hits, pattern } from "../detect/match"

export type Hide = { text: string; as: "LEARNER" | "OTHER_LEARNER" | "ADDRESS" }
export type Mark = { start: number; end: number; token: string }
export type Redacted = { text: string; found: { token: string; original: string }[]; /** Where the tokens sit in `text`, for the preview. */ marks: Mark[] }

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/gu
const PAN = /(?<![A-Za-z0-9])[A-Za-z]{5}\d{4}[A-Za-z](?![A-Za-z0-9])/gu
/** Any run of 10 to 19 digits, however it was spaced: "98765 43210", "98-76-54-32-10". Commas mean money, not a number. */
const DIGIT_RUN = /(?<![\d,.])\+?\d(?:[\s-]{0,2}\d){9,18}(?![\d]|,\d)/gu

const DIGIT_WORD = "zero|oh|shunya|jero|one|two|three|four|five|six|seven|eight|nine|ek|do|teen|chaar|char|paanch|panch|chhe|chhah|che|saat|aath|ath|nau|शून्य|एक|दो|तीन|चार|पांच|पाँच|छह|सात|आठ|नौ"
const SPOKEN_PIECE = `(?:(?:double|triple)\\s+)?(?:${DIGIT_WORD}|\\d{1,5})`
/** "nine eight one zero…": read out one digit at a time. Six or more in a row, most of them words. */
const SPOKEN = pattern(`${SPOKEN_PIECE}(?:[\\s,.-]+${SPOKEN_PIECE}){5,}`)

function digitRun(run: string): string {
  const digits = run.replace(/\D/g, "")
  const mobile = /^(?:91|0)?[6-9]\d{9}$/.test(digits)
  return mobile ? "[PHONE]" : "[ID]"
}

const enoughWords = (run: string) => hits(pattern(DIGIT_WORD), run).length >= 4

/** Every word of a marked name, longest form first, so "Asha Verma", "Asha" and "Verma" are all hidden. */
function nameForms(hide: readonly Hide[]): { re: RegExp; token: string }[] {
  const forms = hide.flatMap(({ text, as }) => {
    const full = text.trim().replace(/\s+/g, " ")
    const words = as === "ADDRESS" ? [] : full.split(" ").filter((w) => w.length >= 3 && !STOP_WORDS.has(w.toLowerCase()))
    return [...new Set([full, ...words])].filter((f) => f.length >= 2).map((f) => ({ f, token: `[${as}]` }))
  })
  return forms.sort((a, b) => b.f.length - a.f.length)
    .map(({ f, token }) => ({ token, re: pattern(f.split(" ").map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+")) }))
}

export function redact(text: string, hide: readonly Hide[]): Redacted {
  const spans: Mark[] = []
  const claim = (start: number, end: number, token: string) => {
    if (end > start && !spans.some((s) => start < s.end && end > s.start)) spans.push({ start, end, token })
  }
  for (const m of text.matchAll(EMAIL)) claim(m.index, m.index + m[0].length, "[EMAIL]")
  for (const m of text.matchAll(DIGIT_RUN)) claim(m.index, m.index + m[0].length, digitRun(m[0]))
  for (const m of text.matchAll(PAN)) claim(m.index, m.index + m[0].length, "[ID]")
  for (const h of hits(SPOKEN, text)) if (enoughWords(h.text)) claim(h.start, h.end, "[PHONE]")
  for (const { re, token } of nameForms(hide)) for (const h of hits(re, text)) claim(h.start, h.end, token)

  spans.sort((a, b) => a.start - b.start)
  let out = ""
  let from = 0
  const found: Redacted["found"] = []
  const marks: Mark[] = []
  for (const s of spans) {
    out += text.slice(from, s.start)
    marks.push({ start: out.length, end: out.length + s.token.length, token: s.token })
    out += s.token
    found.push({ token: s.token, original: text.slice(s.start, s.end) })
    from = s.end
  }
  return { text: out + text.slice(from), found, marks }
}

/** The names to hide for one learner. */
export const hideFor = (learner: Pick<Learner, "displayName" | "hidden"> | null): Hide[] =>
  learner ? [...(learner.displayName ? [{ text: learner.displayName, as: "LEARNER" as const }] : []), ...learner.hidden] : []

export function redactTurns(turns: readonly Turn[], hide: readonly Hide[]): { turns: Turn[]; tokens: RedactionToken[] } {
  const tokens: RedactionToken[] = []
  const out = turns.map((t) => {
    const r = redact(t.text, hide)
    tokens.push(...r.found.map((f) => ({ ...f, turnId: t.id })))
    return { ...t, text: r.text }
  })
  return { turns: out, tokens }
}

/**
 * Gemini quotes what it was shown, so a quote can contain "[LEARNER]". This puts the real words back, using the private
 * token list, so the quote can be checked against the original turn.
 */
export function restoreQuote(quote: string, turnId: string, turns: readonly Turn[], tokens: readonly RedactionToken[]): string {
  if (!/\[(?:PHONE|EMAIL|LEARNER|OTHER_LEARNER|ID|ADDRESS)\]/.test(quote)) return quote
  const original = turns.find((t) => t.id === turnId)?.text ?? ""
  const mine = tokens.filter((t) => t.turnId === turnId)
  let candidates = [quote]
  for (let guard = 0; guard < 8; guard++) {
    const next = candidates.flatMap((c) => {
      const token = /\[(?:PHONE|EMAIL|LEARNER|OTHER_LEARNER|ID|ADDRESS)\]/.exec(c)?.[0]
      return token ? [...new Set(mine.filter((t) => t.token === token).map((t) => t.original))].map((o) => c.replace(token, () => o)) : [c]
    })
    if (next.every((c) => candidates.includes(c))) break
    candidates = next.slice(0, 64)
  }
  return candidates.find((c) => quoteInText(c, original)) ?? quote
}

/**
 * Names Relay can't know to hide until I mark them: "main Asha bol rahi hoon", "Rahul ji". Shown next to the preview, so I
 * can hide them before copying.
 */
const INTRODUCES = /(?:mera\s+naam|my\s+name\s+is|i\s+am|naam\s+hai)\s+([\p{L}\p{M}]{3,})|(?:main|mai)\s+([\p{L}\p{M}]{3,})\s+(?:bol|baat)\s+(?:raha|rahi|kar)|([\p{L}\p{M}]{3,})[\s-]+(?:ji|जी)(?![\p{L}\p{M}])/giu
const NOT_NAMES = new Set(["haan", "han", "nahi", "theek", "thik", "sir", "maam", "madam", "bilkul", "achha", "acha", "kshitij", "namaste", "namaskar", "hello", "main", "aap", "papa", "mummy", "bhaiya", "didi", "wife", "sahi", "abhi", "college", "vidya", "ok", "okay", "yahan", "wahan", "khud", "aapse", "aapko", "ghar"])

export function possibleNames(turns: readonly Turn[], hide: readonly Hide[]): string[] {
  const hidden = new Set(hide.flatMap((h) => h.text.toLowerCase().split(/\s+/)))
  const names = turns.flatMap((t) => [...t.text.matchAll(INTRODUCES)].map((m) => m[1] ?? m[2] ?? m[3] ?? ""))
  return [...new Map(names.filter((n) => n && !NOT_NAMES.has(n.toLowerCase()) && !STOP_WORDS.has(n.toLowerCase()) && !hidden.has(n.toLowerCase())).map((n) => [n.toLowerCase(), n])).values()]
}
