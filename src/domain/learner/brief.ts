/** §10.6. What to know before calling someone, built from their records. No model call, and the contact state comes first. */
import type { Strategy } from "../strategy"
import type { ContactState, HypothesisKind, Learner, LearnerHypothesis, PromiseRecord, Question, TurnRef } from "../types"
import { dismissedTopics, TOPIC_LABEL } from "../detect/topics"
import { promiseStateNow } from "../state"
import { showDue, showDay } from "../time"
import { outreachBlocked } from "../validate/strategy"
import { topHypotheses } from "./hypotheses"
import { inOrder, visibleQuestions, whenOf, type CallEvidence, type LearnerRecords } from "./merge"
import { latestOnly } from "./promises"
import { isOpenQuestion, questionStatus } from "./questions"

export type BriefLine = { text: string; note: string | null; from: TurnRef[]; tone: "plain" | "warn" | "guess" }

export type Brief = {
  /** Set when there must be no outreach. Then everything below is empty except `verify`. */
  blocked: { title: string; detail: string; from: TurnRef | null } | null
  /** A softer limit: they'll call, or one channel only. */
  limit: string | null
  why: BriefLine | null
  open: BriefLine[]
  iOwe: BriefLine[]
  /** They asked, and I never clearly agreed. */
  asked: BriefLine[]
  theyOwe: BriefLine[]
  read: BriefLine[]
  ask: BriefLine | null
  opener: BriefLine | null
  avoid: BriefLine[]
  /** Private checks that involve no contact, such as confirming exam dates. */
  verify: string[]
}

const STATE_TITLE: Record<ContactState["state"], string> = {
  open: "", opt_out: "Don't contact", pause: "Paused", learner_initiative: "They'll contact you", channel_only: "One channel only",
}

const sure = (h: LearnerHypothesis) => (h.confirmedBy === "learner_words" ? "they said so" : h.confirmedBy === "me" ? "you confirmed it" : `${Math.round(h.confidence * 100)}% sure`)
const guess = (h: LearnerHypothesis, prefix = ""): BriefLine => ({
  text: `${prefix}${h.statement}`, note: sure(h), from: h.evidence.filter((e) => e.direction === "supports").map(({ callId, turnId }) => ({ callId, turnId })), tone: h.status === "confirmed" ? "plain" : "guess",
})

export function buildBrief(input: { learner: Pick<Learner, "contactState">; calls: readonly CallEvidence[]; records: LearnerRecords; now: number }): Brief {
  const { records, now } = input
  const { contactState: contact } = input.learner
  const calls = inOrder(input.calls)
  const open = visibleQuestions(records.questions).filter(isOpenQuestion).sort((a, b) => b.mentions.length - a.mentions.length || Date.parse(callTime(calls, b)) - Date.parse(callTime(calls, a)))
  const empty: Brief = { blocked: null, limit: null, why: null, open: [], iOwe: [], asked: [], theyOwe: [], read: [], ask: null, opener: null, avoid: [], verify: [] }

  if (outreachBlocked(contact, now)) {
    const from = contact.source === "me" ? null : contact.source
    return {
      ...empty,
      blocked: { title: STATE_TITLE[contact.state], from, detail: contact.state === "opt_out" ? `Asked not to be contacted on ${showDay(contact.since)}.` : `Asked for a pause on ${showDay(contact.since)}. ${contact.resumeAt ? `You set ${showDay(contact.resumeAt)} to try again.` : "Set a date yourself when you want to try again."}` },
      verify: open.map((q) => `Find out, for yourself: ${q.topic}`),
    }
  }

  const plan = calls.map((c) => c.strategy).filter((s): s is Strategy => s !== null && !s.withdrawn).at(-1) ?? null
  const planRef = plan ? [{ callId: plan.callId, turnId: "" }] : []
  const motive = topHypotheses(records.hypotheses, "motive", 1)[0]
  const promises = latestOnly(records.promises.filter((p) => !["done", "cancelled"].includes(promiseStateNow(p, now))))
  const mine = promises.filter((p) => p.owner === "counsellor")
  const reads = (["fear", "decision_maker"] as HypothesisKind[]).flatMap((kind) => topHypotheses(records.hypotheses, kind, 2).map((h) => guess(h, kind === "decision_maker" ? "Also decides: " : "Fear: ")))
  const line = (text: string | null | undefined, note: string | null = null): BriefLine | null => (text ? { text, note, from: planRef, tone: "plain" } : null)

  return {
    ...empty,
    limit: contact.state === "learner_initiative" ? "They said they'll contact you. Use this when they do; don't call back." : contact.state === "channel_only" ? `Only ${contact.channel ?? "one channel"}. Keep to it.` : null,
    why: motive ? guess(motive) : null,
    open: open.map((q) => ({ text: q.topic, note: questionNote(q), from: q.mentions, tone: q.mentions.length > 1 ? "warn" : "plain" })),
    iOwe: mine.filter((p) => p.basis === "promise").map((p) => owed(p, now)),
    asked: mine.filter((p) => p.basis === "request").map((p) => ({ text: p.action, note: "They asked. You didn't clearly agree", from: [p.source], tone: "plain" })),
    theyOwe: promises.filter((p) => p.owner !== "counsellor").map((p) => owed(p, now)),
    read: reads,
    ask: contact.state === "learner_initiative" ? null : line(plan?.nextCall.firstQuestion),
    opener: contact.state === "learner_initiative" ? null : line(plan?.nextCall.opener),
    avoid: [...(plan?.nextCall.avoid ?? []).map((text): BriefLine => ({ text, note: null, from: planRef, tone: "plain" })), ...ruledOut(calls, plan)],
  }
}

const callTime = (calls: readonly CallEvidence[], q: Question) => {
  const last = q.mentions.at(-1)
  const call = calls.find((c) => c.call.id === last?.callId)?.call
  return call ? whenOf(call) : q.createdAt
}

const questionNote = (q: Question) => {
  const parts = [q.mentions.length > 1 ? `Asked in ${q.mentions.length} calls` : null, questionStatus(q) === "partly_answered" ? "Partly answered" : questionStatus(q) === "deferred" ? "You said you'd come back to it" : null, `"${q.quote}"`]
  return parts.filter(Boolean).join(". ")
}

function owed(p: PromiseRecord, now: number): BriefLine {
  const state = promiseStateNow(p, now)
  const due = p.dueAt ? showDue(p.dueAt) : p.dueWords ? `"${p.dueWords}"` : null
  const note = state === "overdue" ? `Was due ${due}. Nothing shows it's done` : due ? `Due ${due}` : "No time was given"
  return { text: p.action, note, from: [p.source], tone: state === "overdue" ? "warn" : "plain" }
}

/** Things they said aren't a problem, so I don't keep solving them. Skips a topic the plan already lists. */
function ruledOut(calls: readonly CallEvidence[], plan: Strategy | null): BriefLine[] {
  const seen = new Map<string, BriefLine>()
  for (const { call, transcript } of calls) {
    for (const t of transcript.turns) {
      if (t.speaker !== "learner") continue
      for (const topic of dismissedTopics(t.text)) {
        const already = plan?.nextCall.avoid.some((a) => a.toLowerCase().includes(TOPIC_LABEL[topic]) || (topic === "fees" && /\bemi\b/i.test(a)))
        if (!already) seen.set(topic, { text: `Dwelling on ${TOPIC_LABEL[topic]}`, note: `They said it isn't an issue: "${t.text}"`, from: [{ callId: call.id, turnId: t.id }], tone: "plain" })
      }
    }
  }
  return [...seen.values()]
}
