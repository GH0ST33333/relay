/** §7.1 checks 3 and 4: does the turn exist, are the words in it, and did the right person say them, in the right order? */
import type { Evidence, EvidenceRole, RawEvidence, Turn } from "../types"
import { dismissedTopics, mainTopic } from "../detect/topics"
import { locateQuote } from "./quotes"
import { inQuotes, type Reporter } from "./report"

export type Whose = "counsellor" | "their_side" | "learner" | "anyone"
const ALLOWED: Record<Whose, readonly string[]> = {
  counsellor: ["counsellor"], their_side: ["learner", "other"], learner: ["learner"], anyone: ["counsellor", "learner", "other"],
}
const WHO: Record<string, string> = { counsellor: "you", learner: "the learner", other: "someone else on their side", unknown: "a speaker nobody has confirmed" }
const WANTED: Record<Whose, string> = { counsellor: "something you said", their_side: "something their side said", learner: "something the learner said", anyone: "a confirmed speaker" }

export class Relations {
  private readonly position: Map<string, number>

  constructor(readonly turns: readonly Turn[], private readonly report: Reporter, /** Puts back words that redaction hid (§6.5). */ private readonly restore: (quote: string, turnId: string) => string = (q) => q) {
    this.position = new Map(turns.map((t, i) => [t.id, i]))
  }

  at(turnId: string): number {
    return this.position.get(turnId) ?? -1
  }

  turn(turnId: string): Turn | null {
    return this.turns[this.at(turnId)] ?? null
  }

  /** Keeps the quotes that check out. Every one that doesn't is reported with the reason. */
  evidence(raw: readonly RawEvidence[], path: string, whose: Whose): Evidence[] {
    const seen = new Set<string>()
    return raw.flatMap((item, i): Evidence[] => {
      const here = `${path}[${i}]`
      const quote = this.restore(item.quote, item.turnId)
      if (!this.turn(item.turnId) && !/^t\d/.test(item.turnId)) {
        this.report.reject(here, "unknown_turn", `Cites ${item.turnId}, which isn't a turn in this call.`)
        return []
      }
      const found = locateQuote(quote, item.turnId, this.turns)
      if (found.kind === "none") {
        const claimed = this.turn(item.turnId)
        this.report.reject(here, "quote_not_found", claimed ? `${inQuotes(quote)} was quoted from ${item.turnId}, but ${item.turnId} says ${inQuotes(claimed.text)}.` : `Cites ${item.turnId}, which isn't in this transcript.`)
        return []
      }
      if (found.kind === "moved") this.report.fix(here, "quote_moved", `${inQuotes(quote)} was quoted from ${found.from}, but it was said at ${found.turn.id}. Moved.`)
      if (!ALLOWED[whose].includes(found.turn.speaker)) {
        this.report.reject(here, "wrong_speaker", `The line at ${found.turn.id} was used as ${WANTED[whose]}, but it was said by ${WHO[found.turn.speaker]}.`)
        return []
      }
      const key = `${found.turn.id}|${quote}`
      if (seen.has(key)) return []
      seen.add(key)
      return [{ turnId: found.turn.id, quote, role: found.turn.speaker as EvidenceRole }]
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
      this.report.reject(path, "says_the_opposite", `The line at ${e.turnId} was used to support ${inQuotes(statement)}, but the whole line says the opposite: ${inQuotes(line)}.`)
      return false
    })
  }

  first(list: readonly Evidence[]): number {
    return list.length ? Math.min(...list.map((e) => this.at(e.turnId))) : -1
  }
}
