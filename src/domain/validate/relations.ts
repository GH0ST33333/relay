/**
 * §7.1 checks 3 and 4: does the turn exist, are the words in it, and did the right person say them, in the right order?
 * Gemini quoted the lines as they were then. If I corrected one since, its quotes carry over in the corrected words, unless
 * the correction changed what they were quoted for.
 */
import type { Evidence, EvidenceRole, RawEvidence, Turn } from "../types"
import { dismissedTopics, mainTopic } from "../detect/topics"
import { carryQuote, changedParts, flipped, followQuote } from "./linefix"
import { locateQuote } from "./quotes"
import { inQuotes, type Reporter } from "./report"

export type Whose = "counsellor" | "their_side" | "learner" | "anyone"
const ALLOWED: Record<Whose, readonly string[]> = {
  counsellor: ["counsellor"], their_side: ["learner", "other"], learner: ["learner"], anyone: ["counsellor", "learner", "other"],
}
const WHO: Record<string, string> = { counsellor: "you", learner: "the learner", other: "someone else on their side", unknown: "a speaker nobody has confirmed" }
const WANTED: Record<Whose, string> = { counsellor: "something you said", their_side: "something their side said", learner: "something the learner said", anyone: "a confirmed speaker" }

type Carry = (quote: string, before: string, after: string) => string | null

export class Relations {
  private readonly position: Map<string, number>
  private readonly reworded = new Set<string>()
  /** Lines where a correction of mine took something that rested on them. */
  readonly outdated = new Set<string>()

  constructor(
    readonly turns: readonly Turn[], private readonly report: Reporter, /** Puts back words that redaction hid (§6.5). */ private readonly restore: (quote: string, turnId: string) => string = (q) => q,
    /** The same lines as Gemini judged them. */ private readonly judged: readonly Turn[] = turns,
  ) {
    this.position = new Map(turns.map((t, i) => [t.id, i]))
  }

  at(turnId: string): number {
    return this.position.get(turnId) ?? -1
  }

  turn(turnId: string): Turn | null {
    return this.turns[this.at(turnId)] ?? null
  }

  /** The line as Gemini judged it. */
  before(turnId: string): string {
    return this.judged.find((t) => t.id === turnId)?.text ?? ""
  }

  /** A "nahi" came or went in this line since Gemini read it. */
  turnedRound(turnId: string): boolean {
    return changedParts(this.before(turnId), this.turn(turnId)?.text ?? "").some(flipped)
  }

  /** Words that were said in this line then, as they read now. The parts of "Kal … shaam 6 baje" are followed one by one. */
  wordsNow(words: string | null, turnId: string): string | null {
    const [then, now] = [this.before(turnId), this.turn(turnId)?.text ?? ""]
    if (words === null || then === now) return words
    const parts = words.split(" … ").map((part) => followQuote(part, then, now)?.quote ?? null)
    return parts.every((part) => part !== null) ? parts.join(" … ") : null
  }

  /** Keeps the quotes that check out. Every one that doesn't is reported with the reason. `about` is what they are quoted for. */
  evidence(raw: readonly RawEvidence[], path: string, whose: Whose, about: string | null = null): Evidence[] {
    return this.check(raw, path, whose, (quote, before, after) => carryQuote(quote, before, after, about))
  }

  /** The same, for where something was said rather than what it proves: a question is still a question when a "nahi" comes or goes. */
  said(raw: readonly RawEvidence[], path: string, whose: Whose): Evidence[] {
    return this.check(raw, path, whose, (quote, before, after) => followQuote(quote, before, after)?.quote ?? null)
  }

  private check(raw: readonly RawEvidence[], path: string, whose: Whose, carry: Carry): Evidence[] {
    const seen = new Set<string>()
    return raw.flatMap((item, i): Evidence[] => {
      const here = `${path}[${i}]`
      const quote = this.restore(item.quote, item.turnId)
      if (!this.turn(item.turnId) && !/^t\d/.test(item.turnId)) {
        this.report.reject(here, "unknown_turn", `Cites ${item.turnId}, which isn't a turn in this call.`)
        return []
      }
      const then = locateQuote(quote, item.turnId, this.judged)
      // A correction can also make a quote right that Gemini's own transcript had wrong.
      const found = then.kind === "none" ? locateQuote(quote, item.turnId, this.turns) : then
      if (found.kind === "none") {
        const claimed = this.turn(item.turnId)
        this.report.reject(here, "quote_not_found", claimed ? `${inQuotes(quote)} was quoted from ${item.turnId}, but ${item.turnId} says ${inQuotes(claimed.text)}.` : `Cites ${item.turnId}, which isn't in this transcript.`)
        return []
      }
      const turn = this.turn(found.turn.id) ?? found.turn
      const words = turn.text === found.turn.text ? quote : carry(quote, found.turn.text, turn.text)
      if (words === null) {
        this.outdated.add(turn.id)
        this.report.reject(here, "line_corrected", `${inQuotes(quote)} was quoted from ${turn.id}. You corrected that line, and it now says ${inQuotes(turn.text)}.`)
        return []
      }
      if (words !== quote && !this.reworded.has(`${turn.id}|${quote}`)) {
        this.reworded.add(`${turn.id}|${quote}`)
        this.report.fix(here, "reworded", `${inQuotes(quote)} at ${turn.id} now reads ${inQuotes(words)}, as you corrected it.`)
      }
      if (found.kind === "moved") this.report.fix(here, "quote_moved", `${inQuotes(quote)} was quoted from ${found.from}, but it was said at ${turn.id}. Moved.`)
      if (!ALLOWED[whose].includes(turn.speaker)) {
        if (turn.speaker !== found.turn.speaker) this.outdated.add(turn.id)
        this.report.reject(here, "wrong_speaker", `The line at ${turn.id} was used as ${WANTED[whose]}, but it was said by ${WHO[turn.speaker]}.`)
        return []
      }
      const key = `${turn.id}|${words}`
      if (seen.has(key)) return []
      seen.add(key)
      return [{ turnId: turn.id, quote: words, role: turn.speaker as EvidenceRole }]
    })
  }

  one(raw: RawEvidence, path: string, whose: Whose): Evidence | null {
    return this.evidence([raw], path, whose)[0] ?? null
  }

  /** Drops evidence that comes at or before `afterIndex`: a reaction can't happen before the thing it reacts to. */
  after(list: readonly Evidence[], afterIndex: number, path: string, what: string): Evidence[] {
    return list.filter((e) => {
      if (this.at(e.turnId) > afterIndex) return true
      this.report.reject(path, "wrong_order", `The line at ${e.turnId} was given as ${what}, but it comes before that.`)
      return false
    })
  }

  /**
   * For a guess about a worry. "EMI ka issue" is a real quote from "EMI ka issue nahi hai", and it means the opposite, so
   * the whole line decides, not the part that was quoted.
   */
  forWorry(statement: string, list: readonly Evidence[], path: string): Evidence[] {
    const topic = mainTopic(statement)
    return list.filter((e) => {
      const line = this.turn(e.turnId)?.text ?? ""
      if (topic === null || !dismissedTopics(line).includes(topic)) return true
      if (!dismissedTopics(this.before(e.turnId)).includes(topic)) this.outdated.add(e.turnId)
      this.report.reject(path, "says_the_opposite", `The line at ${e.turnId} was used to support ${inQuotes(statement)}, but the whole line says the opposite: ${inQuotes(line)}.`)
      return false
    })
  }

  first(list: readonly Evidence[]): number {
    return list.length ? Math.min(...list.map((e) => this.at(e.turnId))) : -1
  }
}
