/** §10.3. Guesses about what drives a learner, moved only by what they say. */
import type { Evidence, HypothesisEvidence, HypothesisKind, LearnerHypothesis, Transcript, Turn } from "../types"
import { SCHEMA_VERSION, WORRY_KINDS } from "../types"
import { has, pattern } from "../detect/match"
import { dismissedTopics, keywords, mainTopic, overlap, topicsIn, type Topic } from "../detect/topics"
import { derivedId } from "../ids"
import { CONFIRMED_FLOOR, contradict, CONTRADICTED_BELOW, statusFromConfidence, support } from "../state"
import { quoteInText } from "../validate/quotes"
import type { CallEvidence } from "./merge"

const SAME_GUESS = 0.4
const FROM_WORDS = { high: 0.7, medium: 0.5, low: 0.3 } as const

const sameGuess = (a: string, b: string) => overlap(keywords(a), keywords(b)) >= SAME_GUESS

type Seen = { kind: HypothesisKind; statement: string; confidence: number; evidence: Evidence[]; contrary: Evidence[]; from: "review" | "plan" }

function seenIn({ review, strategy }: CallEvidence): Seen[] {
  const s = review.learnerSnapshot
  return [
    ...(s.primaryMotive ? [{ kind: "motive" as const, statement: s.primaryMotive.statement, confidence: FROM_WORDS[s.primaryMotive.confidence], evidence: s.primaryMotive.evidence, contrary: [], from: "review" as const }] : []),
    ...(s.hiddenFear ? [{ kind: "fear" as const, statement: s.hiddenFear.statement, confidence: FROM_WORDS[s.hiddenFear.confidence], evidence: s.hiddenFear.evidence, contrary: [], from: "review" as const }] : []),
    ...s.decisionMakers.map((d) => ({ kind: "decision_maker" as const, statement: d.who, confidence: FROM_WORDS.medium, evidence: d.evidence, contrary: [], from: "review" as const })),
    // Even a withdrawn strategy keeps the guesses whose quotes still stand: those are still fair guesses.
    ...(strategy?.read.hypotheses ?? []).map((h) => ({ ...h, from: "plan" as const })),
  ]
}

const topicOf = (h: { statement: string; evidence: readonly { quote: string }[] }): Topic | null => mainTopic(h.statement) ?? mainTopic(h.evidence.map((e) => e.quote).join(" "))

/** Their line in this call that says this worry isn't one. */
function dismissal(topic: Topic | null, transcript: Pick<Transcript, "turns">): Turn | null {
  return topic === null ? null : transcript.turns.find((t) => t.speaker === "learner" && dismissedTopics(t.text).includes(topic)) ?? null
}

const AGREES_WITH_IT = pattern("(?:haan|ji|bilkul|exactly|sahi)[^.?!]{0,20}(?:wahi|yahi|sahi\\s+bola|bilkul|exactly)|(?:wahi|yahi)\\s+(?:dar|problem|issue|dikkat|tension|baat)\\s+(?:hai|he)|haan\\s+bilkul|exactly|हाँ\\s+वही|यही\\s+(?:डर|दिक्कत)")
const SAYS_IT = pattern("(?:mujhe|mera|meri|मुझे)\\s+(?:\\p{L}+\\s+){0,3}(?:ka|ki|se|का|की)\\s+(?:dar|darr|tension|chinta|fikar|problem|dikkat|डर|चिंता)\\s+(?:hai|he|है)|mujhe\\s+(?:\\p{L}+\\s+){1,4}(?:chahiye|karna\\s+hai|seekhni\\s+hai)")

/** Their own words confirming it: "haan, wahi dar hai" to my guess, or saying it outright. */
function confirmation(h: Pick<LearnerHypothesis, "statement" | "kind">, topic: Topic | null, transcript: Pick<Transcript, "turns">): Turn | null {
  const relevant = (text: string) => (topic !== null && topicsIn(text).some((t) => topicsIn(h.statement).includes(t))) || overlap(keywords(h.statement), keywords(text)) >= SAME_GUESS
  return transcript.turns.find((t, i) => {
    if (t.speaker !== "learner" || (topic !== null && dismissedTopics(t.text).includes(topic))) return false
    if (has(SAYS_IT, t.text) && relevant(t.text)) return true
    const mine = transcript.turns.slice(Math.max(0, i - 2), i).filter((x) => x.speaker === "counsellor").at(-1)
    return has(AGREES_WITH_IT, t.text) && mine !== undefined && relevant(mine.text)
  }) ?? null
}

const asEvidence = (callId: string, list: readonly { turnId: string; quote: string }[], direction: HypothesisEvidence["direction"]) => list.map((e) => ({ callId, turnId: e.turnId, quote: e.quote, direction }))
const addEvidence = (h: LearnerHypothesis, more: readonly HypothesisEvidence[]) => {
  for (const e of more) if (!h.evidence.some((x) => x.callId === e.callId && x.turnId === e.turnId && x.direction === e.direction)) h.evidence.push(e)
}

export function mergeHypotheses(learnerId: string, calls: readonly CallEvidence[], existing: readonly LearnerHypothesis[], now: string): LearnerHypothesis[] {
  const found: LearnerHypothesis[] = []
  const mine = new Map(existing.map((h) => [h.id, h]))

  for (const evidence of calls) {
    const { call, transcript } = evidence
    const at = call.startedAt ?? call.createdAt
    const supported = new Set<LearnerHypothesis>()
    const createdHere = new Set<LearnerHypothesis>()

    const seen = seenIn(evidence)
    for (const s of seen) {
      const same = found.find((h) => h.kind === s.kind && sameGuess(h.statement, s.statement))
      const h = same ?? create(s, seen, call.id, at)
      if (!same) {
        found.push(h)
        createdHere.add(h)
      } else if (createdHere.has(h)) {
        // Two reads of the same call are one piece of news. The strategist's number is the more careful one.
        if (s.from === "plan") h.confidence = s.confidence
      } else if (!supported.has(h) && h.status !== "retired") h.confidence = support(h.confidence)
      supported.add(h)
      addEvidence(h, [...asEvidence(call.id, s.evidence, "supports"), ...asEvidence(call.id, s.contrary, "contradicts")])
      h.lastUpdated = at
    }

    for (const h of found) {
      const topic = topicOf(h)
      const wasContradicted = h.status === "contradicted"
      const no = WORRY_KINDS.includes(h.kind) ? dismissal(topic, transcript) : null
      if (no) {
        h.confidence = contradict(h.confidence)
        // A quote that leaves out its own "nahi" was never support.
        h.evidence = h.evidence.filter((e) => !(e.callId === call.id && e.turnId === no.id && e.direction === "supports"))
        addEvidence(h, asEvidence(call.id, [{ turnId: no.id, quote: no.text }], "contradicts"))
        h.lastUpdated = at
        const nothingLeft = !h.evidence.some((e) => e.direction === "supports")
        h.status = h.confidence < CONTRADICTED_BELOW || nothingLeft ? "contradicted" : statusFromConfidence(h.confidence)
        h.confirmedBy = null
        continue
      }
      if (wasContradicted && !supported.has(h)) {
        h.status = "retired"
        continue
      }
      if (h.status === "retired" && !supported.has(h)) continue
      const yes = supported.has(h) || h.confirmedBy ? confirmation(h, topic, transcript) : null
      if (yes) {
        h.confidence = Math.max(h.confidence, CONFIRMED_FLOOR)
        h.confirmedBy = "learner_words"
        addEvidence(h, asEvidence(call.id, [{ turnId: yes.id, quote: yes.text }], "supports"))
      }
      h.status = h.confirmedBy ? "confirmed" : statusFromConfidence(h.confidence)
    }
  }

  function create(s: Seen, seen: readonly Seen[], callId: string, at: string): LearnerHypothesis {
    const taken = (id: string) => found.some((h) => h.id === id)
    // It goes back to the record it had, whichever call it comes from now, so a mark of mine stays on the guess I put it on.
    const known = existing.filter((h) => h.kind === s.kind && !taken(h.id) && sameGuess(h.statement, s.statement))
    // Otherwise it's keyed by what it is about, not by its wording, so my marks survive a re-review that phrases it differently.
    const key = [learnerId, s.kind, callId, mainTopic(s.statement) ?? keywords(s.statement)[0] ?? ""].join("|")
    const anothers = (id: string) => seen.some((x) => x !== s && x.kind === s.kind && sameGuess(mine.get(id)?.statement ?? "", x.statement))
    const next = (n = 0): string => {
      const id = derivedId("hypothesis", key, String(n))
      return taken(id) || anothers(id) ? next(n + 1) : id
    }
    const id = (known.find((h) => h.mine) ?? known[0])?.id ?? next()
    return {
      id, learnerId, kind: s.kind, statement: s.statement, confidence: s.confidence, status: statusFromConfidence(s.confidence), evidence: [], firstSeen: at, lastUpdated: at, confirmedBy: null,
      mine: mine.get(id)?.mine ?? null, createdAt: mine.get(id)?.createdAt ?? now, updatedAt: now, schemaVersion: SCHEMA_VERSION,
    }
  }

  return [...found, ...leftovers(found, calls, existing, now)].map(withMyWord)
}

/**
 * A guess that was here before and that nothing produces any more, because a correction took its evidence away. It stays
 * visible as contradicted or retired, so I can see what changed (F11). If its calls were deleted, it goes with them.
 */
function leftovers(found: readonly LearnerHypothesis[], calls: readonly CallEvidence[], existing: readonly LearnerHypothesis[], now: string): LearnerHypothesis[] {
  const byCall = new Map(calls.map((c) => [c.call.id, c]))
  return existing.filter((h) => !found.some((f) => f.id === h.id)).flatMap((h): LearnerHypothesis[] => {
    const here = h.evidence.filter((e) => byCall.has(e.callId))
    if (!here.length) return []
    const still = here.filter((e) => quoteInText(e.quote, byCall.get(e.callId)?.transcript.turns.find((t) => t.id === e.turnId)?.text ?? ""))
    const topic = topicOf({ statement: h.statement, evidence: [] })
    const no = calls.map((c) => ({ c, turn: WORRY_KINDS.includes(h.kind) ? dismissal(topic, c.transcript) : null })).find((x) => x.turn)
    // A quote that leaves out its own "nahi" was never support, here either.
    const others = still.filter((e) => !(e.callId === no?.c.call.id && e.turnId === no.turn?.id))
    if (no?.turn && (!others.some((e) => e.direction === "supports") || h.status === "contradicted")) {
      const evidence = [...others, { callId: no.c.call.id, turnId: no.turn.id, quote: no.turn.text, direction: "contradicts" as const }]
      // Already counted once: re-running the check must not shrink it again.
      return [{ ...h, evidence, confidence: h.status === "contradicted" ? h.confidence : contradict(h.confidence), status: "contradicted", confirmedBy: null, updatedAt: now }]
    }
    return [{ ...h, evidence: still, status: "retired", confirmedBy: null, updatedAt: now }]
  })
}

function withMyWord(h: LearnerHypothesis): LearnerHypothesis {
  if (!h.mine) return h
  const statement = h.mine.statement ?? h.statement
  if (h.mine.status === "retired") return { ...h, statement, status: "retired" }
  if (h.mine.status === "confirmed") return { ...h, statement, status: "confirmed", confirmedBy: "me", confidence: Math.max(h.confidence, CONFIRMED_FLOOR) }
  return { ...h, statement }
}

const ACTIVE: readonly LearnerHypothesis["status"][] = ["candidate", "supported", "confirmed"]
export const isActive = (h: Pick<LearnerHypothesis, "status">) => ACTIVE.includes(h.status)

/** §10.3: at most three active guesses of each kind, strongest first. */
export const topHypotheses = (all: readonly LearnerHypothesis[], kind: HypothesisKind, max = 3) =>
  all.filter((h) => h.kind === kind && isActive(h)).sort((a, b) => Number(b.status === "confirmed") - Number(a.status === "confirmed") || b.confidence - a.confidence).slice(0, max)
