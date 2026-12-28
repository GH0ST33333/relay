/** What the strategist is told about a learner's earlier calls. Facts and open items only, no scores. */
import type { PromiseRecord, Question } from "../types"
import { promiseStateNow } from "../state"
import { showDay } from "../time"
import { redact, type Hide } from "../packet/redact"
import { inOrder, whenOf, type CallEvidence } from "./merge"
import { isOpenQuestion } from "./questions"

export function learnerHistory(calls: readonly CallEvidence[], records: { questions: readonly Question[]; promises: readonly PromiseRecord[] }, before: string, hide: readonly Hide[], now: number) {
  const earlier = inOrder(calls).filter((c) => c.call.id !== before && Date.parse(whenOf(c.call)) <= Date.parse(whenOf(calls.find((x) => x.call.id === before)?.call ?? c.call)))
  return earlier.reverse().map(({ call, review }) => {
    const s = review.learnerSnapshot
    const here = <T extends { callId: string }>(ref: T) => ref.callId === call.id
    const lines = [
      review.learnerGoal && `Goal: ${review.learnerGoal.statement}`,
      s.primaryMotive && `Possible motive: ${s.primaryMotive.statement}`,
      s.hiddenFear && `Possible fear: ${s.hiddenFear.statement}`,
      ...s.decisionMakers.map((d) => `Also decides: ${d.who}`),
      ...s.constraints.map((c) => `Constraint: ${c.statement}`),
      ...records.questions.filter((q) => here(q.firstAsked)).map((q) => `Asked: "${q.quote}" (${isOpenQuestion(q) ? "still open" : "settled"})`),
      ...records.promises.filter((p) => here(p.source)).map((p) => `${p.owner === "counsellor" ? "Kshitij" : "They"} said: ${p.action} (${promiseStateNow(p, now)})`),
    ].filter((l): l is string => Boolean(l))
    return { callId: call.id, title: `Earlier call, ${showDay(whenOf(call))} (${(call.purposeOverride ?? review.purpose).replaceAll("_", " ")})`, lines: lines.map((l) => redact(l, hide).text) }
  })
}
