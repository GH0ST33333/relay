/**
 * §7.5. The few passages worth hearing again. A transcript can quote itself perfectly and still be wrong, so this looks
 * for lines where one misheard word would change the advice.
 */
import type { Review, Transcript, Turn, TurnCheck } from "../types"
import { changeTalkIn, contactProposals, PROMISE } from "../detect/detectors"
import { FEAR_WORD, SUSTAIN_TALK } from "../detect/lexicon"
import { has, pattern } from "../detect/match"
import { findAmounts } from "../detect/money"
import { topicsIn } from "../detect/topics"
import { findDates, TIME_WORDS } from "../detect/when"
import { fingerprint } from "../review"
import { isUndecided } from "../score"

export type CheckReason = "hard_flag" | "meaning_could_flip" | "amount" | "date" | "promise" | "refusal" | "consent" | "unsure_speaker"
export type QueueItem = { turnId: string; reasons: CheckReason[]; flagIds: string[] }

export const REASON_TEXT: Record<CheckReason, string> = {
  hard_flag: "Behind a possible hard flag",
  meaning_could_flip: "One missed 'nahi' would reverse this",
  amount: "An amount you might repeat",
  date: "A date or deadline",
  promise: "A promise",
  refusal: "A refusal or a request to stop",
  consent: "A commitment",
  unsure_speaker: "The speaker label is uncertain",
}

export const MAX_ITEMS = 8
const NEGATED = pattern("nahi|nahin|nai|nhi|not|mat|नहीं|मत")
const DECIDES = pattern("fees?|emi|payment|pay|admission|register|registration|join|lena|karna|decide|फीस|पेमेंट")

/**
 * F11's lesson: when Gemini drops a "nahi", there is no "nahi" left to look for. So this fires on any line of theirs where
 * a topic meets a problem word, negated or not, and on a negation next to a decision.
 */
const couldFlip = (t: Turn) => t.speaker !== "counsellor" && ((has(FEAR_WORD, t.text) && topicsIn(t.text).length > 0) || (has(NEGATED, t.text) && (has(DECIDES, t.text) || has(SUSTAIN_TALK, t.text))))

const isChecked = (t: Turn, checks: readonly TurnCheck[]) => checks.some((c) => c.turnId === t.id && c.fingerprint === fingerprint(t))

export function verificationQueue(transcript: Pick<Transcript, "turns" | "speakerConfirmed">, review: Pick<Review, "flags"> | null, checks: readonly TurnCheck[]): QueueItem[] {
  const { turns } = transcript
  const hard = (review?.flags ?? []).filter((f) => f.severity === "hard" && isUndecided(f))
  const refusals = new Set(contactProposals(turns).filter((p) => p.state !== "open").map((p) => p.turnId))
  const flagsAt = (t: Turn) => hard.filter((f) => f.evidence.some((e) => e.turnId === t.id && e.role === "counsellor")).map((f) => f.id)

  const why = (t: Turn): CheckReason[] => [
    ...(flagsAt(t).length ? ["hard_flag" as const] : []),
    ...(couldFlip(t) ? ["meaning_could_flip" as const] : []),
    ...(findAmounts(t.text).length ? ["amount" as const] : []),
    ...(findDates(t.text).length || (t.speaker === "counsellor" && /last date|deadline/i.test(t.text)) ? ["date" as const] : []),
    ...(has(PROMISE, t.text) && has(TIME_WORDS, t.text) ? ["promise" as const] : []),
    ...(refusals.has(t.id) ? ["refusal" as const] : []),
    ...(t.speaker === "learner" && ["commitment", "activation"].includes(changeTalkIn(t.text)?.kind ?? "") ? ["consent" as const] : []),
    ...(t.speaker === "unknown" || (!transcript.speakerConfirmed && t.speakerConfidence === "low") ? ["unsure_speaker" as const] : []),
  ]
  const all = turns.filter((t) => !isChecked(t, checks)).map((t) => ({ turnId: t.id, reasons: why(t), flagIds: flagsAt(t) })).filter((i) => i.reasons.length)

  // Hard flags first: until they are settled there is no Call score. Then the spec's order, two of a kind at most, so ten
  // amounts can't push out the one line that would flip the advice.
  const order: CheckReason[] = ["hard_flag", "meaning_could_flip", "amount", "date", "promise", "refusal", "consent", "unsure_speaker"]
  const chosen: QueueItem[] = []
  for (const limit of [2, MAX_ITEMS]) {
    for (const reason of order) {
      const lead = all.filter((i) => i.reasons[0] === reason || i.reasons.includes(reason))
      for (const item of lead) {
        if (chosen.length >= MAX_ITEMS) break
        if (chosen.includes(item) || (reason !== "hard_flag" && chosen.filter((c) => c.reasons.includes(reason)).length >= limit)) continue
        chosen.push(item)
      }
    }
  }
  return chosen
}
