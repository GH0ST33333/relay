/**
 * §7.2. Does this quote really appear in the transcript? Only the listed clean-ups are allowed, and no fuzzy
 * matching: if it doesn't match, it doesn't count.
 */
import type { Turn } from "../types"

/** Spelling pairs from §7.2. "main" is left alone: it means both "I" and "in", so folding it could change the sense. */
const SAME_WORD: Record<string, string> = {
  he: "hai", nahin: "nahi", nai: "nahi", kyaa: "kya", ha: "haan", han: "haan", thik: "theek", kr: "kar", me: "mein",
}

const MARKERS = /\[(?:unclear[^\]]*|pause[^\]]*|laughs?[^\]]*|laughter|overlap[^\]]*)\]/giu

export function normaliseQuote(text: string): string {
  return text
    .replace(MARKERS, " ")
    .normalize("NFKC")
    .toLowerCase()
    // Zero-width joiners are invisible and come and go when Devanagari text is copied.
    .replace(/[\u200B-\u200D\u2060\uFEFF]/g, "")
    // "1,20,000" and "120000" are the same number; other commas are punctuation.
    .replace(/(?<=\d),(?=\d)/g, "")
    .replace(/['’‘]/g, "")
    .replace(/[.,!?;:"“”…\-–—।]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .map((word) => SAME_WORD[word] ?? word)
    .join(" ")
}

/** One word of a line, as quotes compare it, and where it sits in the line. */
export type Word = { word: string; start: number; end: number }

/** The same punctuation that `normaliseQuote` ignores, and "1,20,000" stays one word. */
const WORD = /(?:\d,(?=\d)|[^\s.,!?;:"“”…\-–—।])+/gu

export function wordsOf(text: string): Word[] {
  // Markers count as nothing, but keep their width, so the positions still fit the original line.
  const line = text.replace(MARKERS, (marker) => " ".repeat(marker.length)).replace(/\uFEFF/g, "\u200B")
  return [...line.matchAll(WORD)].map((m) => ({ word: normaliseQuote(m[0]), start: m.index, end: m.index + m[0].length })).filter((w) => w.word)
}

/** Whole words only, so "kar" can't be "found" inside "karna". */
export function quoteInText(quote: string, text: string): boolean {
  const q = normaliseQuote(quote)
  return q.length > 0 && ` ${normaliseQuote(text)} `.includes(` ${q} `)
}

export type QuoteMatch =
  | { kind: "match"; turn: Turn }
  /** The words are real but belong to another turn. */
  | { kind: "moved"; turn: Turn; from: string }
  | { kind: "none" }

/** Shorter quotes ("haan ji") appear in many turns, so moving one would just be picking a turn at random. */
const MIN_WORDS_TO_MOVE = 3

export function locateQuote(quote: string, claimedTurnId: string, turns: readonly Turn[]): QuoteMatch {
  const claimed = turns.find((t) => t.id === claimedTurnId)
  if (claimed && quoteInText(quote, claimed.text)) return { kind: "match", turn: claimed }
  if (normaliseQuote(quote).split(" ").length < MIN_WORDS_TO_MOVE) return { kind: "none" }
  const elsewhere = turns.filter((t) => quoteInText(quote, t.text))
  const [only] = elsewhere
  return only && elsewhere.length === 1 ? { kind: "moved", turn: only, from: claimedTurnId } : { kind: "none" }
}
