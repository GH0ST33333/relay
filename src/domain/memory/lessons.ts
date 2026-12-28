/** §11.2. Turns a correction into a one-line rule about judging. A lesson reaches Gemini only after I approve it. */
import type { CallPurpose, Correction, CorrectionReason, Lesson, LessonScope, Speaker } from "../types"
import { tokens } from "../detect/match"
import { jaccard, keywords } from "../detect/topics"

export type LessonContext = {
  /** Already redacted. */
  quote?: string
  geminiReading?: string
  criterionName?: string
  purpose?: CallPurpose
  myRating?: string
  geminiRating?: string
  flagLabel?: string
  scope: LessonScope
}

export type LessonDraft = { text: string; scope: LessonScope }

const note = (c: Pick<Correction, "note">) => c.note.trim().replace(/[.\s]+$/, "")
const short = (text: string, max = 80) => (text.length > max ? `${text.slice(0, text.lastIndexOf(" ", max))}…` : text)
const words = (purpose: CallPurpose | undefined) => (purpose ?? "these").replaceAll("_", " ")

/** null when this kind of correction doesn't generalise, or when there is nothing to say without a note. */
export function draftLesson(c: Pick<Correction, "reasonCode" | "note">, x: LessonContext): LessonDraft | null {
  const make = (text: string): LessonDraft => ({ text, scope: x.scope })
  switch (c.reasonCode) {
    case "misread_intent":
      return note(c) && x.quote ? make(`When a learner says "${short(x.quote)}", it usually means ${note(c)}${x.geminiReading ? `, not ${x.geminiReading}` : ""}.`) : null
    case "not_applicable":
      return x.criterionName ? make(`"${x.criterionName}" does not apply to ${words(x.purpose)} calls${note(c) ? ` when ${note(c)}` : ""}.`) : null
    case "too_harsh":
    case "too_lenient":
      return x.criterionName && note(c) ? make(`For "${x.criterionName}", ${note(c)}.${x.quote && x.myRating && x.geminiRating ? ` Example: "${short(x.quote)}" should be about ${x.myRating}, not ${x.geminiRating}.` : ""}`) : null
    case "flag_wrong_deadline_was_real":
      return make("A real intake or exam deadline stated with its date is not false urgency.")
    case "flag_wrong_other":
      return note(c) ? make(`${x.flagLabel ?? "Flags"}: ${note(c)}.`) : null
    default:
      return null
  }
}

const ROLE: Record<Speaker, string> = { counsellor: "Kshitij", learner: "the learner", other: "someone else on the learner's side", unknown: "unclear" }

/** One wrong speaker label says nothing about other calls. The same phrase mislabelled three times does. */
export function speakerLesson(fixes: readonly { text: string; to: Speaker; callId: string }[]): LessonDraft | null {
  const counts = new Map<string, Set<string>>()
  for (const f of fixes) {
    const w = tokens(f.text)
    for (let n = 2; n <= 5; n++) for (let i = 0; i + n <= w.length; i++) {
      const key = `${f.to}|${w.slice(i, i + n).join(" ")}`
      counts.set(key, (counts.get(key) ?? new Set()).add(f.callId))
    }
  }
  const best = [...counts].filter(([key, calls]) => calls.size >= 3 && keywords(key.split("|")[1] ?? "").length > 0).sort((a, b) => b[0].length - a[0].length)[0]
  if (!best) return null
  const [to = "unknown", phrase = ""] = best[0].split("|")
  return { text: `In Kshitij's calls, turns where someone says "${phrase}" are usually ${ROLE[to as Speaker]}.`, scope: {} }
}

const sameScope = (a: LessonScope, b: LessonScope) => (["criterionId", "flagCode", "technique", "topic", "purpose"] as const).every((k) => a[k] === b[k])

/** An earlier lesson that says nearly the same thing about the same thing. */
export const similarLesson = (draft: LessonDraft, lessons: readonly Lesson[]): Lesson | null =>
  lessons.find((l) => sameScope(l.scope, draft.scope) && (l.text === draft.text || jaccard(keywords(l.text), keywords(draft.text)) >= 0.6)) ?? null

export const MAX_LESSONS = 20

/** The lessons most likely to matter for this call: scope first, then the newest. */
export function pickLessons(lessons: readonly Lesson[], call: { purpose: CallPurpose | null; criterionIds: readonly string[]; topics: readonly string[] }, max = MAX_LESSONS): Lesson[] {
  const relevance = ({ scope }: Lesson) => {
    if (scope.purpose && call.purpose && scope.purpose !== call.purpose) return -1
    if (scope.criterionId && !call.criterionIds.includes(scope.criterionId)) return -1
    return (scope.criterionId ? 1 : 0) + (scope.purpose ? 1 : 0) + (scope.topic && call.topics.includes(scope.topic) ? 2 : 0) + (scope.flagCode ? 1 : 0)
  }
  return lessons.filter((l) => l.active && l.approved).map((l) => ({ l, r: relevance(l) })).filter((x) => x.r >= 0)
    .sort((a, b) => b.r - a.r || Date.parse(b.l.createdAt) - Date.parse(a.l.createdAt)).slice(0, max).map((x) => x.l)
}

/** The reasons that fit each kind of correction, for the picker. */
export const REASONS: Record<"rating" | "flag" | "moment" | "hypothesis" | "question_status" | "speaker" | "turn_text", { code: CorrectionReason; label: string }[]> = {
  rating: [{ code: "too_harsh", label: "Too harsh" }, { code: "too_lenient", label: "Too lenient" }, { code: "not_applicable", label: "Doesn't apply here" }, { code: "misread_intent", label: "Misread what they meant" }, { code: "other", label: "Something else" }],
  flag: [{ code: "flag_wrong_deadline_was_real", label: "The deadline was real" }, { code: "flag_wrong_other", label: "Wrong for another reason" }, { code: "misread_intent", label: "Misread what was meant" }],
  moment: [{ code: "misread_intent", label: "Misread what they meant" }, { code: "other", label: "Something else" }],
  hypothesis: [{ code: "misread_intent", label: "Misread what they meant" }, { code: "other", label: "Something else" }],
  question_status: [{ code: "misread_intent", label: "It was answered" }, { code: "other", label: "Something else" }],
  speaker: [{ code: "wrong_speaker", label: "Wrong speaker" }],
  turn_text: [{ code: "mistranscribed", label: "Wrong words" }],
}
