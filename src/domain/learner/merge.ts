/** Part 10. Rebuilds a learner's records from every accepted review, in call order, and keeps the edits I made by hand. */
import type { Strategy } from "../strategy"
import type { Call, LearnerHypothesis, PromiseRecord, Question, Review, Transcript } from "../types"
import { mergeHypotheses } from "./hypotheses"
import { mergePromises } from "./promises"
import { mergeQuestions, type UnsureQuestion } from "./questions"

/** `strategy` is what stands of it today, never the saved plan, so nothing built on words I corrected gets in here. */
export type CallEvidence = { call: Call; review: Review; transcript: Transcript; strategy: Strategy | null }
export type LearnerRecords = { questions: Question[]; promises: PromiseRecord[]; hypotheses: LearnerHypothesis[] }

export const whenOf = (call: Pick<Call, "startedAt" | "createdAt">) => call.startedAt ?? call.createdAt
export const inOrder = <T extends { call: Pick<Call, "id" | "startedAt" | "createdAt"> }>(calls: readonly T[]): T[] =>
  [...calls].sort((a, b) => Date.parse(whenOf(a.call)) - Date.parse(whenOf(b.call)) || a.call.id.localeCompare(b.call.id))

export function projectLearner(learnerId: string, calls: readonly CallEvidence[], existing: LearnerRecords, now: string): LearnerRecords & { unsure: UnsureQuestion[] } {
  const ordered = inOrder(calls)
  const { questions, unsure } = mergeQuestions(learnerId, ordered, existing.questions, now)
  // A question I merged into another keeps its record, so the choice is remembered the next time this runs.
  const merged = existing.questions.filter((q) => q.mergedInto && !questions.some((x) => x.id === q.id) && ordered.some((c) => c.call.id === q.firstAsked.callId))
  return { questions: [...questions, ...merged], promises: mergePromises(learnerId, ordered, existing.promises, now), hypotheses: mergeHypotheses(learnerId, ordered, existing.hypotheses, now), unsure }
}

/** What to show: merged-away questions are bookkeeping. */
export const visibleQuestions = (questions: readonly Question[]) => questions.filter((q) => !q.mergedInto)
