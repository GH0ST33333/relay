/**
 * §1.4, "a strategist that suggests a lie is a broken strategist". Every line Relay would hand me to say goes through the
 * same detectors that check what I actually said.
 */
import type { FlagCode, Turn } from "../types"
import { DETECTORS } from "../detect/detectors"
import { has, pattern } from "../detect/match"

const WHY: Partial<Record<FlagCode, string>> = {
  false_urgency: "pushes a deadline or scarcity nobody confirmed",
  guarantee: "promises an outcome",
  fear_shame: "uses fear or shame",
  hidden_total: "quotes an instalment without the total",
}
const NO_COST = pattern("no[\\s-]*cost\\s+emi|zero[\\s-]*(?:cost|interest)\\s+emi|0\\s*%\\s*(?:interest\\s+)?emi")

/** Why a suggested line can't be used, or null when it's fine. */
export function unsafeSuggestion(line: string): string | null {
  const turn: Turn = { id: "t001", speaker: "counsellor", otherLabel: null, speakerConfidence: "high", startMs: null, endMs: null, text: line, gloss: null, unclear: false, overlap: false }
  if (has(NO_COST, line)) return "calls an EMI no-cost"
  for (const name of ["urgency", "guarantee", "fear_shame", "emi_without_total"]) {
    const flag = DETECTORS[name]?.({ turns: [turn], learnerNames: [] })[0]?.flag
    if (flag) return WHY[flag] ?? "breaks an integrity rule"
  }
  return null
}
