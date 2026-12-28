/** §10.2. One question can run through several calls. It stays open until something answers it, and asking again reopens it. */
import type { Question, QuestionObservation, QuestionStatus } from "../types"
import { SCHEMA_VERSION } from "../types"
import { keywords, overlap } from "../detect/topics"
import { derivedId } from "../ids"
import { nextQuestionStatus, type QuestionEvent } from "../state"
import type { CallEvidence } from "./merge"

const SAME_QUESTION = 0.5
const words = (topic: string, quote: string) => keywords(`${topic} ${quote}`)
const isSame = (q: Question, o: QuestionObservation) =>
  q.topic.trim().toLowerCase() === o.topic.trim().toLowerCase() || overlap(words(q.topic, q.quote), words(o.topic, o.question.quote)) >= SAME_QUESTION

const EVENT: Record<QuestionStatus, QuestionEvent | null> = {
  answered: "answered", partly_answered: "partly_answered", deferred: "deferred", withdrawn: "withdrawn", open: null, unknown: null,
}

/** A new question that could be the same as more than one earlier one. Relay asks instead of guessing. */
export type UnsureQuestion = { questionId: string; couldBe: string[] }

export function mergeQuestions(learnerId: string, calls: readonly CallEvidence[], existing: readonly Question[], now: string): { questions: Question[]; unsure: UnsureQuestion[] } {
  const questions: Question[] = []
  const unsure: UnsureQuestion[] = []
  const mine = new Map(existing.map((q) => [q.id, q]))

  for (const { call, review } of calls) {
    for (const o of review.questions) {
      const at = { callId: call.id, turnId: o.question.turnId }
      const id = derivedId("question", learnerId, at.callId, at.turnId)
      const before = mine.get(id)
      // Gemini already grouped the repeats inside one call, so two questions in the same call are two questions.
      const matches = questions.filter((q) => !q.mentions.some((m) => m.callId === call.id) && isSame(q, o))
      const chosen = before?.mergedInto ? questions.find((q) => q.id === before.mergedInto) : matches.length === 1 ? matches[0] : undefined
      if (chosen) {
        if (!chosen.mentions.some((m) => m.callId === at.callId)) {
          chosen.mentions.push(at)
          chosen.status = step(chosen.status, "asked_again")
        }
        settle(chosen, o, at)
        continue
      }
      if (matches.length > 1) unsure.push({ questionId: id, couldBe: matches.map((q) => q.id) })
      const q: Question = {
        id, learnerId, topic: o.topic, firstAsked: at, mentions: [at], status: o.status === "unknown" ? "unknown" : "open", resolvedIn: null, quote: o.question.quote,
        myOverride: before?.myOverride ?? null, mergedInto: null, createdAt: before?.createdAt ?? now, updatedAt: now, schemaVersion: SCHEMA_VERSION,
      }
      settle(q, o, at)
      questions.push(q)
    }
  }
  return { questions, unsure }
}

function settle(q: Question, o: QuestionObservation, at: { callId: string; turnId: string }) {
  const event = EVENT[o.status]
  if (event) q.status = step(q.status, event)
  q.resolvedIn = q.status === "answered" ? { callId: at.callId, turnId: o.answerEvidence.find((e) => e.role === "counsellor")?.turnId ?? at.turnId } : null
}

function step(from: QuestionStatus, event: QuestionEvent): QuestionStatus {
  const next = nextQuestionStatus(from, event)
  return next.ok ? next.value : from
}

/** My word wins over the calls'. */
export const questionStatus = (q: Pick<Question, "status" | "myOverride">): QuestionStatus => q.myOverride ?? q.status
export const isOpenQuestion = (q: Pick<Question, "status" | "myOverride">) => ["open", "partly_answered", "deferred", "unknown"].includes(questionStatus(q))
