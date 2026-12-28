/** §11.4. Packs memory into a strategy packet by priority, and records exactly what went in. Review packets never use this. */
import type { Lesson } from "../types"
import { wordsIn, type Example } from "./similarity"

export const DEFAULT_BUDGET_WORDS = 3000

/** `parts` are the pieces an item may be cut between. Nothing is ever cut inside a piece. */
type Item = { id: string; head: string; parts: string[] }

export type PackedMemory = { learnerHistory: string; lessons: string; playbook: string; examples: string; /** Which calls and lessons are in the text. */ snapshotIds: string[]; words: number }

export function packMemory(input: {
  /** This learner's own earlier calls, newest first. */
  history: readonly { callId: string; title: string; lines: string[] }[]
  lessons: readonly Lesson[]
  examples: readonly Example[]
  playbook?: readonly { id: string; text: string }[]
}, budget = DEFAULT_BUDGET_WORDS): PackedMemory {
  let left = Math.max(0, budget)
  const snapshotIds: string[] = []

  const pack = (items: readonly Item[]): string[] => items.flatMap((item) => {
    const head = wordsIn(item.head)
    const kept: string[] = []
    let used = head
    for (const part of item.parts) {
      const cost = wordsIn(part)
      if (used + cost > left) break
      kept.push(part)
      used += cost
    }
    if ((item.parts.length && !kept.length) || used > left) return []
    left -= used
    snapshotIds.push(item.id)
    return [[item.head, ...kept].filter(Boolean).join("\n")]
  })

  const examples = (kind: Example["kind"]) => input.examples.filter((e) => e.kind === kind).map((e, i): Item => ({
    // Labelled so that a quote from here can't be mistaken for this call: these have no g-numbers at all.
    id: e.callId, head: `REFERENCE ${kind === "worked" ? "W" : "L"}${i + 1} (another learner). ${e.why}`, parts: e.exchanges.map((x) => `${x}\n--`),
  }))

  // Order is the priority: this learner first, then rules, what worked, my playbook, and what didn't work.
  const learnerHistory = pack(input.history.map((h) => ({ id: h.callId, head: h.title, parts: h.lines }))).join("\n\n")
  const lessons = pack(input.lessons.map((l) => ({ id: l.id, head: `- ${l.text}`, parts: [] }))).join("\n")
  const worked = pack(examples("worked"))
  const playbook = pack((input.playbook ?? []).map((p) => ({ id: p.id, head: `- ${p.text}`, parts: [] }))).join("\n")
  const lost = pack(examples("lost"))
  return { learnerHistory, lessons, playbook, examples: [...worked, ...lost].join("\n\n"), snapshotIds, words: Math.max(0, budget) - left }
}
