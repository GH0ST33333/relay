/**
 * §7.1.5. A suggested line may only contain an amount, percentage or date that was said in the call. Anything else is
 * replaced with a placeholder, because I would repeat it to a learner.
 */
import { findAmounts, type Amount } from "../detect/money"
import { findDates, sameDate, type CalendarDate } from "../detect/when"

export type SaidFacts = { amounts: Amount[]; dates: CalendarDate[] }

export const factsSaid = (texts: readonly string[]): SaidFacts => ({
  amounts: texts.flatMap(findAmounts),
  dates: texts.flatMap(findDates),
})

export const CHECK_AMOUNT = "[check amount]"
export const CHECK_DATE = "[check date]"

export type Unsupported = { text: string; kind: "amount" | "date" }

/**
 * Weekdays and times ("Monday 7 baje") are left alone: a next-call plan has to propose them. Calendar dates
 * ("15 Jan") are facts about an intake or an exam, so they need support.
 */
export function checkClaims(line: string, said: SaidFacts): { line: string; unsupported: Unsupported[] } {
  const supported = (a: Amount, value: number) => said.amounts.some((s) => s.kind === a.kind && (s.value === value || s.high === value))
  const bad = [
    ...findAmounts(line).filter((a) => !supported(a, a.value) || (a.high !== null && !supported(a, a.high))).map((a) => ({ ...a, what: "amount" as const })),
    ...findDates(line).filter((d) => !said.dates.some((s) => sameDate(s, d))).map((d) => ({ ...d, what: "date" as const })),
  ].sort((a, b) => b.start - a.start)

  let out = line
  for (const { start, end, what } of bad) out = `${out.slice(0, start)}${what === "amount" ? CHECK_AMOUNT : CHECK_DATE}${out.slice(end)}`
  return { line: out, unsupported: bad.reverse().map(({ text, what }) => ({ text, kind: what })) }
}
