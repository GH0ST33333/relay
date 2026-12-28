/** §11.3. Past calls like this one, from other learners, to show the strategist what worked and what didn't. */
import type { CallPurpose, IntegrityFlag, LeadStage, Review, Transcript } from "../types"
import { tokens } from "../detect/match"
import { jaccard, keywords, topicsIn } from "../detect/topics"
import type { OutcomeGroup } from "../learner/stall"
import { redact, type Hide } from "../packet/redact"
import type { CallEvidence } from "../learner/merge"

export type LengthBucket = "<3" | "3-7" | "7-15" | "15+"
export const lengthBucket = (sec: number | null): LengthBucket | null => (sec === null ? null : sec < 180 ? "<3" : sec < 420 ? "3-7" : sec < 900 ? "7-15" : "15+")

const BAND: Record<LeadStage, string | null> = {
  new: "early", counselled: "early", rcb: "early", nr: "early", warm: "warm", hot: "hot", lock_hot: "hot", payment: "closed", admission: "closed", ni: "cold", follow_up_ni: "cold", lost: "cold", unknown: null,
}

export type LibraryCall = {
  callId: string
  learnerId: string | null
  purpose: CallPurpose
  programmes: string[]
  stage: LeadStage
  length: LengthBucket | null
  topics: string[]
  keywords: string[]
}

/** The 30 content words they used most, plus the topics of their questions and worries. */
export function describe(e: Pick<CallEvidence, "call" | "review" | "transcript">, about: { programmes: readonly string[]; stage: LeadStage }): LibraryCall {
  const words = e.transcript.turns.filter((t) => t.speaker === "learner").flatMap((t) => keywords(t.text))
  const counts = new Map<string, number>()
  for (const w of words) counts.set(w, (counts.get(w) ?? 0) + 1)
  const s = e.review.learnerSnapshot
  const concerns = [...e.review.questions.map((q) => `${q.topic} ${q.question.quote}`), s.hiddenFear?.statement ?? "", ...s.constraints.map((c) => c.statement)]
  return {
    callId: e.call.id, learnerId: e.call.learnerId, purpose: e.call.purposeOverride ?? e.review.purpose, programmes: [...about.programmes], stage: about.stage, length: lengthBucket(e.call.durationSec),
    topics: [...new Set(concerns.flatMap((c) => topicsIn(c)))], keywords: [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 30).map(([w]) => w),
  }
}

/** The weights from §11.3. They add up to 1. */
export function similarity(a: LibraryCall, b: LibraryCall): number {
  const same = (x: unknown, y: unknown) => (x !== null && x === y ? 1 : 0)
  return 0.3 * jaccard(a.topics, b.topics) + 0.2 * same(a.purpose, b.purpose) + 0.15 * (a.programmes.some((p) => b.programmes.includes(p)) ? 1 : 0)
    + 0.15 * same(BAND[a.stage], BAND[b.stage]) + 0.1 * same(a.length, b.length) + 0.1 * jaccard(a.keywords, b.keywords)
}

export type Candidate = { about: LibraryCall; evidence: CallEvidence; outcome: OutcomeGroup; hide: Hide[] }
export type Example = { callId: string; learnerId: string | null; sim: number; kind: "worked" | "lost"; why: string; exchanges: string[] }

const MAX_WINS = 5
const LOST_NEEDED = 5
const LOST_SIMILARITY = 0.4

/** A hard flag I haven't cleared keeps a call out: a sale built on a fake deadline is not an example of anything. */
const tainted = (flags: readonly IntegrityFlag[]) => flags.some((f) => f.severity === "hard" && !["disputed", "dismissed", "superseded"].includes(f.state))
const voicedPlan = (r: Review) => r.ratings.some((x) => x.criterionId === "B.learner_voiced_plan" && (x.myOverride?.rating ?? x.rating ?? 0) >= 3)

export function findSimilar(target: LibraryCall, library: readonly Candidate[]): Example[] {
  const usable = library.filter(({ about, evidence: { call, review } }) =>
    about.callId !== target.callId && (about.learnerId === null || about.learnerId !== target.learnerId) && !call.excludeFromStats && !review.stale && !tainted(review.flags))
  const ranked = usable.map((c) => ({ c, sim: similarity(target, c.about) })).sort((a, b) => b.sim - a.sim || a.c.about.callId.localeCompare(b.c.about.callId))

  const converted = ranked.filter(({ c }) => c.outcome === "converted")
  const strong = ranked.filter(({ c }) => c.outcome !== "converted" && c.outcome !== "lost" && (c.evidence.review.computed.adjustedB ?? 0) >= 75 && voicedPlan(c.evidence.review))
  const lost = ranked.filter(({ c, sim }) => c.outcome === "lost" && sim >= LOST_SIMILARITY)
  return [
    ...[...converted, ...strong].slice(0, MAX_WINS).map(({ c, sim }) => example(c, sim, "worked", c.outcome === "converted" ? "This learner enrolled" : "A strong call; no outcome yet")),
    ...(lost.length >= LOST_NEEDED ? lost.slice(0, 2).map(({ c, sim }) => example(c, sim, "lost", "This learner didn't enrol")) : []),
  ].filter((e) => e.exchanges.length)
}

/** Only the exchanges that mattered: the best-rated influence moves and the turning points, each with what came before and after. */
function example({ about, evidence, hide }: Candidate, sim: number, kind: Example["kind"], outcome: string): Example {
  const { review, transcript } = evidence
  const best = review.ratings.filter((r) => r.criterionId.startsWith("B.") && r.landed && (r.rating ?? 0) >= 3).sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0)).slice(0, 2)
  const centres = [...new Set([...best.flatMap((r) => r.evidence.filter((e) => e.role === "counsellor").map((e) => e.turnId)), ...review.decisiveMoments.map((d) => d.turnId)])]
  const covered = new Set<number>()
  const exchanges = centres.flatMap((id) => {
    const at = transcript.turns.findIndex((t) => t.id === id)
    const range = [at - 1, at, at + 1].filter((i) => i >= 0 && i < transcript.turns.length)
    if (at < 0 || covered.has(at)) return []
    range.forEach((i) => covered.add(i))
    return [range.map((i) => line(transcript, i, hide)).join("\n")]
  })
  const move = best[0]?.criterionId.slice(2).replaceAll("_", " ")
  return { callId: about.callId, learnerId: about.learnerId, sim, kind, why: `${outcome}${move ? `; shows ${move}` : ""}.`, exchanges }
}

function line(transcript: Pick<Transcript, "turns">, i: number, hide: readonly Hide[]): string {
  const t = transcript.turns[i]
  if (!t) return ""
  const who = t.speaker === "counsellor" ? "Kshitij" : t.speaker === "learner" ? "Learner" : t.otherLabel ? `Other (${t.otherLabel})` : "Other"
  // In someone else's packet this person is "another learner".
  return `${who}: ${redact(t.text, hide.map((h) => (h.as === "LEARNER" ? { ...h, as: "OTHER_LEARNER" } : h))).text}`
}

export const wordsIn = (text: string) => text.split(/\s+/).filter(Boolean).length
export const contentWords = (text: string) => tokens(text).length
