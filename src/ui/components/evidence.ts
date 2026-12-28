/** A quote that can always be clicked back to the line it came from, with the four marks from §7.5. */
import { fingerprint } from "../../domain/review"
import { showClock } from "../../domain/time"
import type { Evidence, Turn } from "../../domain/types"
import type { CallView } from "../../services/calls"
import { h, spoken } from "../dom"

export const SPEAKER: Record<Turn["speaker"], string> = { counsellor: "You", learner: "Learner", other: "Other", unknown: "Unclear" }
export const speakerName = (t: Pick<Turn, "speaker" | "otherLabel">) => (t.speaker === "other" && t.otherLabel ? t.otherLabel.charAt(0).toUpperCase() + t.otherLabel.slice(1) : SPEAKER[t.speaker])

/** Relay's notes name lines by their own codes ("t021"). On screen that's the time I'd find them at. */
export const atTimes = (text: string, turns: readonly Turn[]) => text.replace(/\bt\d{3,}\b/g, (id) => {
  const at = turns.findIndex((t) => t.id === id)
  const start = turns[at]?.startMs ?? null
  return at < 0 ? id : start === null ? `line ${at + 1}` : showClock(start)
})

/** Scrolls the transcript to a line and marks it. */
export function jumpTo(turnId: string) {
  const line = document.getElementById(`turn-${turnId}`)
  if (!line) return
  document.querySelectorAll(".turn--here").forEach((el) => el.classList.remove("turn--here"))
  line.classList.add("turn--here")
  line.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" })
  line.focus({ preventScroll: true })
}

export function marksFor(v: CallView, turn: Turn) {
  const check = v.checks.filter((c) => c.turnId === turn.id && c.fingerprint === fingerprint(turn) && c.result !== "unclear").at(-1)
  return {
    words: true,
    speaker: Boolean(v.transcript?.speakerConfirmed) || turn.speakerConfidence === "high",
    heard: check?.how === "audio",
    checked: check?.how === "without_audio",
  }
}

export function quote(v: CallView, e: Evidence): HTMLElement {
  const turn = v.transcript?.turns.find((t) => t.id === e.turnId)
  const m = turn ? marksFor(v, turn) : null
  const mark = (on: boolean, letter: string, yes: string, no: string) => h("span", { class: `mark4${on ? " mark4--on" : ""}`, title: on ? yes : no }, h("span", { "aria-hidden": "true" }, letter), spoken(on ? yes : no))
  return h("button", { type: "button", class: `quote quote--${e.role}`, on: { click: () => jumpTo(e.turnId) } },
    h("span", { class: "quote__text" }, `“${e.quote}”`),
    h("span", { class: "quote__meta" }, h("span", { class: "time" }, turn ? showClock(turn.startMs) : ""), turn ? speakerName(turn) : "",
      m && h("span", { class: "marks" },
        mark(m.words, "W", "Words match the transcript.", "Words not matched."), mark(m.speaker, "S", "Speaker confirmed.", "Speaker not confirmed."),
        mark(m.heard || m.checked, "A", m.heard ? "You listened to this." : "Checked without audio.", "Not listened to."), mark(false, "F", "Fact checked against a source.", "Fact not checked against a source."))))
}

export const quotes = (v: CallView, list: readonly Evidence[], label?: string) => (list.length ? h("div", { class: "quotes" }, label && h("p", { class: "label" }, label), list.map((e) => quote(v, e))) : null)

export const MARKS_LEGEND = "W words match the transcript · S speaker confirmed · A you listened · F fact checked against a source"
