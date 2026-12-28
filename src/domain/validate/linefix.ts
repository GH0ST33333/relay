/** What a correction did to a line: how many words it changed, and what became of a quote taken from it. */
import { negations } from "../detect/lexicon"
import { clauseAround, keywords, mainTopic, topicsIn, type Span } from "../detect/topics"
import { checkClaims, factsSaid } from "./claims"
import { wordsOf, type Word } from "./quotes"

type Range = { from: number; to: number }
/** Words that were replaced, added or removed together. `to` is the word after the last one, so an addition has nothing in `was`. */
type Hunk = { was: Range; now: Range }

/** For each word before, the word it is now, or -1. Keeps as many words as it can, in order. */
function align(before: readonly Word[], after: readonly Word[]): number[] {
  const width = after.length + 1
  const shared = new Uint16Array((before.length + 1) * width)
  const at = (i: number, j: number) => shared[i * width + j] ?? 0
  const same = (i: number, j: number) => before[i]?.word === after[j]?.word
  for (let i = before.length - 1; i >= 0; i--) for (let j = after.length - 1; j >= 0; j--) shared[i * width + j] = same(i, j) ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1))
  const to = before.map(() => -1)
  for (let i = 0, j = 0; i < before.length && j < after.length; ) {
    if (same(i, j)) to[i++] = j++
    else if (at(i + 1, j) >= at(i, j + 1)) i++
    else j++
  }
  return to
}

function hunks(to: readonly number[], length: number): Hunk[] {
  const found: Hunk[] = []
  let [i, j] = [0, 0]
  for (const [k, hit] of [...to, length].entries()) {
    if (hit < 0) continue
    if (k > i || hit > j) found.push({ was: { from: i, to: k }, now: { from: j, to: hit } })
    i = k + 1
    j = hit + 1
  }
  return found
}

const compare = (before: string, after: string) => {
  const [b, a] = [wordsOf(before), wordsOf(after)]
  const to = align(b, a)
  return { b, a, to, changes: hunks(to, a.length) }
}
const size = (r: Range) => r.to - r.from

/**
 * Up to half of the words, rounded up, so one word is always small. Past that it isn't the same line any more. Swapping,
 * adding or dropping a word each count as one.
 */
export function isSmallFix(before: string, after: string): boolean {
  const { b, a, changes } = compare(before, after)
  const changed = changes.reduce((sum, h) => sum + Math.max(size(h.was), size(h.now)), 0)
  return changed <= Math.ceil(Math.max(b.length, a.length) / 2)
}

const span = (words: readonly Word[], r: Range): Span => ({ start: words[r.from]?.start ?? 0, end: words[r.to - 1]?.end ?? 0 })
const thought = (line: string, stretch: Span) => {
  const { start, end } = clauseAround(line, stretch)
  return line.slice(start, end).trim()
}

/**
 * Where an added word would have been: the words beside it that share its sentence. Nothing, if it came with a sentence
 * of its own. `mine` is the side that has the word, `theirs` the side that doesn't.
 */
function gap(line: string, words: readonly Word[], mine: Range, theirs: Range): Range {
  const { start, end } = clauseAround(line, span(words, mine))
  const beside = (w: Word | undefined) => (w && w.start >= start && w.end <= end ? 1 : 0)
  return { from: theirs.from - beside(words[mine.from - 1]), to: theirs.to + beside(words[mine.to]) }
}

/** Each thought the fix touched, in the old words and the new: "EMI ka issue hai" → "EMI ka issue nahi hai". */
export function changedParts(before: string, after: string): { was: string; now: string }[] {
  const { b, a, changes } = compare(before, after)
  const read = (line: string, words: readonly Word[], r: Range) => (size(r) ? thought(line, span(words, r)) : "")
  const parts = changes.map((h) => ({
    was: read(before, b, size(h.was) ? h.was : gap(after, a, h.now, h.was)),
    now: read(after, a, size(h.now) ? h.now : gap(before, b, h.was, h.now)),
  }))
  return parts.filter((p, i) => parts.findIndex((x) => x.was === p.was && x.now === p.now) === i)
}

/** The same quote in the corrected words, with the thought it sits in, before and after. Null when too little of it is left. */
export function followQuote(quote: string, before: string, after: string): { quote: string; was: string; now: string } | null {
  const q = wordsOf(quote)
  const { b, a, to, changes } = compare(before, after)
  const first = b.findIndex((_, i) => q.every((w, k) => b[i + k]?.word === w.word))
  if (!q.length || first < 0) return null
  const last = first + q.length - 1
  /** A word that was replaced: its own stand-in when the counts match, otherwise the whole replacement. */
  const place = (i: number, edge: "from" | "to") => {
    const hit = to[i] ?? -1
    if (hit >= 0) return edge === "from" ? hit : hit + 1
    const h = changes.find((c) => i >= c.was.from && i < c.was.to)
    if (!h) return -1
    return size(h.was) === size(h.now) ? h.now.from + (i - h.was.from) + (edge === "to" ? 1 : 0) : h.now[edge]
  }
  const range = { from: place(first, "from"), to: place(last, "to") }
  if (size(range) < 1) return null
  const where = span(a, range)
  // A whole line stays whole, with its "[laughs]", and a question keeps its question mark.
  const whole = q.length === b.length && size(range) === a.length
  const mark = /[?!.…।]\s*$/.test(quote) ? /^[?!.…।]*/.exec(after.slice(where.end))?.[0].length ?? 0 : 0
  const now = whole ? after.trim() : after.slice(where.start, where.end + mark)
  return isSmallFix(quote, now) ? { quote: now, was: thought(before, span(b, { from: first, to: last + 1 })), now: thought(after, where) } : null
}

/** A "nahi" came or went. */
export const flipped = (p: { was: string; now: string }) => negations(p.was) !== negations(p.now)

/**
 * A quote from a corrected line, in the corrected words. Null when the fix changed what it was quoted for: a "nahi" came or
 * went, too little of it is left, or the words that tied it to `about` are gone ("EMI ka issue hai" → "Exam ka issue hai").
 */
export function carryQuote(quote: string, before: string, after: string, about: string | null = null): string | null {
  const found = followQuote(quote, before, after)
  if (!found || flipped(found)) return null
  if (about === null) return found.quote
  const subject = mainTopic(about)
  if (subject && topicsIn(found.was).includes(subject) && !topicsIn(found.now).includes(subject)) return null
  const tie = keywords(about).filter((word) => keywords(quote).includes(word))
  return tie.length && !tie.some((word) => keywords(found.quote).includes(word)) ? null : found.quote
}

/** Whether a decision about these words still fits them: a small fix, no "nahi" came or went, and no new amount or date. */
export const sameClaim = (before: string, after: string) =>
  before === after || (isSmallFix(before, after) && !flipped({ was: before, now: after }) && !checkClaims(after, factsSaid([before])).unsupported.length)
