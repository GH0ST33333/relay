/** §10.5. Where a quiet or lost learner stalled. It says "no counselling miss found" as plainly as it names a miss. */
import type { LeadStage, OutcomeEvent, PromiseRecord, Question, TurnRef } from "../types"
import { wordCount } from "../detect/match"
import { DAY_MS } from "../time"
import { inOrder, whenOf, type CallEvidence } from "./merge"
import { isOpenQuestion } from "./questions"
import { promiseStateNow } from "../state"

export type OutcomeGroup = "converted" | "lost" | "open" | "excluded"

const REACHED: readonly LeadStage[] = ["payment", "admission"]

/** §5.12. Follow-up NI is kept apart until I decide what it means. */
export function outcomeGroup(events: readonly OutcomeEvent[], lastCallAt: string | null, now: number): OutcomeGroup {
  if (events.some((e) => REACHED.includes(e.stage))) return "converted"
  const latest = [...events].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0]?.stage
  if (latest === "follow_up_ni") return "excluded"
  if (latest === "ni" || latest === "lost") return "lost"
  const progressed = Math.max(...events.map((e) => Date.parse(e.at)), lastCallAt ? Date.parse(lastCallAt) : -Infinity)
  return lastCallAt && now - progressed >= 30 * DAY_MS ? "lost" : "open"
}

export type Stall = {
  lastTwoWay: (TurnRef & { quote: string }) | null
  lastRequest: (TurnRef & { quote: string }) | null
  firstUnanswered: (TurnRef & { quote: string }) | null
  owed: { text: string; ref: TurnRef }[]
  since: string[]
  alternative: string | null
  label: "within_my_control" | "external" | "unknown"
  verdict: string
}

const REQUEST = /(?:dijiye|dijiyega|kar do|bhej do|bata do|bataiye|please|chahiye|दीजिए)/iu

export function findStall(input: {
  calls: readonly CallEvidence[]
  questions: readonly Question[]
  promises: readonly PromiseRecord[]
  outcomes: readonly OutcomeEvent[]
  now: number
}): Stall | null {
  const calls = inOrder(input.calls)
  const last = calls.at(-1)
  if (!last) return null
  const group = outcomeGroup(input.outcomes, whenOf(last.call), input.now)
  const quietDays = (input.now - Date.parse(whenOf(last.call))) / DAY_MS
  if (!(group === "lost" || (group === "open" && quietDays >= 7))) return null

  const { turns } = last.transcript
  const refer = (turnId: string, quote: string) => ({ callId: last.call.id, turnId, quote })
  const twoWay = turns.flatMap((t, i) => (t.speaker === "learner" && wordCount(t.text) > 8 && turns.slice(i + 1, i + 3).some((n) => n.speaker === "counsellor") ? [t] : [])).at(-1)
  const request = turns.filter((t) => t.speaker === "learner" && REQUEST.test(t.text)).at(-1)
  const open = input.questions.filter(isOpenQuestion).sort((a, b) => b.mentions.length - a.mentions.length)[0]
  const owed = input.promises.filter((p) => p.owner === "counsellor" && p.basis === "promise" && ["proposed", "agreed", "overdue"].includes(promiseStateNow(p, input.now)))
  const reason = [...input.outcomes].filter((o) => o.reason).at(-1)
  const plan = last.plan && !last.plan.stale ? last.plan : null

  const misses = [
    ...(open ? [`"${open.quote}" is still open${open.mentions.length > 1 ? ` after ${open.mentions.length} calls` : ""}`] : []),
    ...owed.map((p) => `nothing shows "${p.action}" was done`),
  ]
  const label = misses.length ? "within_my_control" : reason?.reasonSource === "learner_said" ? "external" : "unknown"
  return {
    lastTwoWay: twoWay ? refer(twoWay.id, twoWay.text) : null,
    lastRequest: request ? refer(request.id, request.text) : null,
    firstUnanswered: open ? { ...open.firstAsked, quote: open.quote } : null,
    owed: owed.map((p) => ({ text: p.action, ref: p.source })),
    since: input.outcomes.filter((o) => Date.parse(o.at) > Date.parse(whenOf(last.call))).map((o) => `Marked ${o.stage.replaceAll("_", " ")}${o.reason ? `: ${o.reason}` : ""}`),
    alternative: reason?.reason ?? plan?.stall.alternativeExplanation ?? null,
    label,
    verdict: misses.length ? `Worth checking: ${misses.join("; ")}.` : "No counselling miss found.",
  }
}
