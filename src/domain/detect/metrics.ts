/** §8.2. Numbers about one call. Anything the transcript can't support is null with a reason, never a guess. */
import type { CallMetrics, LearnerSnapshot, TechniqueMoment, ThirdShare, Turn } from "../types"
import { anchorAndFee, changeTalkIn, DETECTORS, isQuestion } from "./detectors"
import { isPoliteness, SUSTAIN_TALK } from "./lexicon"
import { has, pattern, tokens } from "./match"

type Tags = Pick<LearnerSnapshot, "changeTalk" | "sustainTalk">

const OPEN_WORD = pattern("kaise|kaisa|kaisi|kyun|kyu|kyon|kaun|kaunsa|kaunsi|konsa|kab|kahan|kitn[aie]|kis(?:ne|e|se|ka|ki|ke)?|what|how|why|which|who|where|when|batao|bataiye|bataye|कैसे|क्यों|कौन|कब|कहाँ|कितन[ाीे]|बताइए|बताओ")
/** "Kya aap job karte ho?" expects yes or no, although it starts with "kya". "Aap kya karte ho?" is open. */
const YES_NO_KYA = /^\s*(?:(?:toh?|aur|achha|ok|sir|ma'am|तो|और)[\s,]+)*(?:kya|क्या)\s+(?:aap\w*|ap\w*|ye|yeh|wo|woh|is\w*|koi|main|hum|abhi|fees|emi|online|exam|आप\S*|ये|कोई)(?![\p{L}])/iu
const KYA = pattern("kya|क्या")

const questionSentences = (turn: Turn) => turn.text.split(/(?<=[?!।.])\s+/).filter((s) => s.includes("?") || (!turn.text.includes("?") && isQuestion(s)))
export const isOpenQuestion = (sentence: string) => has(OPEN_WORD, sentence) || (has(KYA, sentence) && !YES_NO_KYA.test(sentence))

const median = (values: number[]) => {
  if (!values.length) return null
  const s = [...values].sort((a, b) => a - b)
  const mid = s.length >> 1
  return s.length % 2 ? (s[mid] ?? 0) : ((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2
}

type Timed = Turn & { startMs: number; endMs: number }
const isTimed = (t: Turn): t is Timed => t.startMs !== null && t.endMs !== null

export function computeMetrics(input: {
  turns: readonly Turn[]
  /** Speakers confirmed by me, or labelled with high confidence. */
  rolesOk: boolean
  learnerNames: readonly string[]
  /** Checked tags from the review. Without a review the detectors' own tags are used. */
  tags: Tags | null
  moments: readonly TechniqueMoment[]
}): CallMetrics {
  const { turns, rolesOk } = input
  const mine = turns.filter((t) => t.speaker === "counsellor")
  const timed = turns.filter(isTimed)
  const timedUnavailable = !turns.length ? "No transcript" : timed.length < turns.length * 0.9 ? "Most turns have no start or end time" : !rolesOk ? "Confirm who is speaking first" : null

  const questions = mine.flatMap(questionSentences)
  const open = questions.filter(isOpenQuestion)
  const reflections = input.moments.filter((m) => m.technique === "reflection").length
  const { fee } = anchorAndFee(turns)
  const feeIndex = fee ? turns.indexOf(fee.turn) : -1
  const names = DETECTORS.name_use?.({ turns, learnerNames: input.learnerNames }).length ?? 0

  return {
    approximate: true,
    timedUnavailable,
    ...(timedUnavailable ? NO_TIMES : timedMetrics(timed)),
    counsellorQuestions: questions.length,
    openQuestionShare: questions.length ? open.length / questions.length : null,
    reflectionToQuestion: questions.length ? reflections / questions.length : null,
    changeTalk: talkShares(turns, input.tags ?? detectedTags(turns)),
    endCommitment: endCommitment(turns, input.tags ?? detectedTags(turns)),
    prematurePitches: DETECTORS.premature_pitch?.({ turns, learnerNames: [] }).length ?? 0,
    openQuestionsBeforeFee: fee ? turns.slice(0, feeIndex).filter((t) => t.speaker === "counsellor").flatMap(questionSentences).filter(isOpenQuestion).length : null,
    minutesToFirstFee: fee?.turn.startMs != null && turns[0]?.startMs != null ? (fee.turn.startMs - turns[0].startMs) / 60_000 : null,
    nameUses: input.learnerNames.some((n) => n.trim()) ? names : null,
  }
}

const NO_TIMES = { talkShare: null, overlapSec: null, longestCounsellorSec: null, longestLearnerSec: null, medianGapSec: null, quickReplies: null, interruptions: null }

function timedMetrics(turns: readonly Timed[]) {
  const spoken = { counsellor: 0, learner: 0, other: 0, unknown: 0 }
  let overlapMs = 0
  let latestEnd = 0
  let interruptions = 0
  const gaps: number[] = []
  turns.forEach((t, i) => {
    // Time two people share is counted once, on its own, not in both people's totals.
    const shared = Math.max(0, Math.min(latestEnd, t.endMs) - t.startMs)
    overlapMs += shared
    spoken[t.speaker] += Math.max(0, t.endMs - t.startMs - shared)
    latestEnd = Math.max(latestEnd, t.endMs)
    const before = turns[i - 1]
    if (t.speaker !== "counsellor" || before?.speaker !== "learner") return
    gaps.push(Math.max(0, t.startMs - before.endMs) / 1000)
    if (!isPoliteness(t.text) && (t.startMs < before.endMs || t.overlap)) interruptions++
  })
  const total = spoken.counsellor + spoken.learner + spoken.other
  // Gemini gives whole seconds. At that resolution every back-to-back turn looks like a 0 s gap, so counting
  // replies under 0.3 s would count almost all of them.
  const coarse = turns.every((t) => t.startMs % 1000 === 0 && t.endMs % 1000 === 0)
  return {
    talkShare: total ? spoken.counsellor / total : null,
    overlapSec: overlapMs / 1000,
    longestCounsellorSec: longestStreak(turns, "counsellor"),
    longestLearnerSec: longestStreak(turns, "learner"),
    medianGapSec: median(gaps),
    quickReplies: coarse ? null : gaps.filter((g) => g < 0.3).length,
    interruptions,
  }
}

/** One person's longest run. The other side's "haan ji" doesn't break it. */
function longestStreak(turns: readonly Timed[], who: "counsellor" | "learner"): number {
  let best = 0
  let start: number | null = null
  let end = 0
  for (const t of turns) {
    if (t.speaker === who) {
      start ??= t.startMs
      end = t.endMs
      best = Math.max(best, end - start)
    } else if (!isPoliteness(t.text)) start = null
  }
  return best / 1000
}

// ---------------------------------------------------------------- Change talk and sustain talk

export function detectedTags(turns: readonly Turn[]): Tags {
  const learner = turns.filter((t) => t.speaker === "learner")
  return {
    changeTalk: learner.flatMap((t) => {
      const tag = changeTalkIn(t.text)
      return tag ? [{ turnId: t.id, kind: tag.kind, strength: tag.strength }] : []
    }),
    sustainTalk: learner.filter((t) => has(SUSTAIN_TALK, t.text) && !isPoliteness(t.text)).map((t) => ({ turnId: t.id, kind: "sustain", strength: 1 as const })),
  }
}

/** 0 to 1 along the call, by time when there is one and by turn order otherwise. */
function position(turns: readonly Turn[]): { by: "time" | "turn_order"; of(turn: Turn): number } {
  const first = turns[0]?.startMs
  const last = turns.at(-1)?.endMs ?? turns.at(-1)?.startMs
  if (first != null && last != null && last > first && turns.every((t) => t.startMs !== null)) {
    return { by: "time", of: (t) => Math.min(0.9999, Math.max(0, ((t.startMs ?? first) - first) / (last - first))) }
  }
  const learner = turns.filter((t) => t.speaker === "learner")
  return { by: "turn_order", of: (t) => Math.max(0, learner.indexOf(t)) / Math.max(1, learner.length) }
}

/** Below this a share says nothing, so it reads "unavailable" (§8.2). */
const MIN_DIRECTIONAL = 2

function talkShares(turns: readonly Turn[], tags: Tags): CallMetrics["changeTalk"] {
  const where = position(turns)
  const change = new Set(tags.changeTalk.map((t) => t.turnId))
  const sustain = new Set(tags.sustainTalk.map((t) => t.turnId))
  const count = (list: Turn[]): ThirdShare => {
    let c = 0
    let s = 0
    for (const t of list) {
      if (t.unclear || change.has(t.id) === sustain.has(t.id)) continue
      if (change.has(t.id)) c++
      else s++
    }
    return { share: c + s >= MIN_DIRECTIONAL ? c / (c + s) : null, change: c, sustain: s, excluded: list.length - c - s }
  }
  const learner = turns.filter((t) => t.speaker === "learner")
  const third = (n: number) => count(learner.filter((t) => Math.floor(where.of(t) * 3) === n))
  return { by: where.by, thirds: [third(0), third(1), third(2)], whole: count(learner) }
}

const COMMITTING = new Set(["commitment", "activation", "taking_steps"])

function endCommitment(turns: readonly Turn[], tags: Tags): 0 | 1 | 2 | 3 {
  const where = position(turns)
  const late = new Set(turns.filter((t) => t.speaker === "learner" && !t.unclear && where.of(t) >= 0.8).map((t) => t.id))
  return tags.changeTalk.filter((t) => late.has(t.turnId) && COMMITTING.has(t.kind)).reduce<0 | 1 | 2 | 3>((top, t) => (t.strength > top ? t.strength : top), 0)
}

/** Every word the learner's side said, for comparing calls later (§11.3). */
export const learnerWords = (turns: readonly Turn[]) => turns.filter((t) => t.speaker === "learner").flatMap((t) => tokens(t.text))
