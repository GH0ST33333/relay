/** The transcript, with every line editable. An edit makes a new revision; the original is always kept. */
import { showClock } from "../../domain/time"
import type { Speaker, Turn } from "../../domain/types"
import { editTurn, type CallView, type Edited } from "../../services/calls"
import type { App } from "../app"
import { h, spoken } from "../dom"
import { button, draft, plural, select } from "./common"
import { marksFor, speakerName } from "./evidence"

type Note = { sign: string; label: string; tone: "flag" | "open" | "moment" | "turning" }

function notesFor(v: CallView, id: string): Note[] {
  const r = v.review
  if (!r) return []
  const cites = (list: readonly { turnId: string }[]) => list.some((e) => e.turnId === id)
  const labels = new Set<Note>()
  if (r.flags.some((f) => f.severity !== "review" && !["dismissed", "disputed", "superseded"].includes(f.state) && f.evidence.some((e) => e.turnId === id && e.role === "counsellor"))) labels.add({ sign: "⚑", label: "Flag", tone: "flag" })
  if (r.questions.some((q) => ["open", "partly_answered", "unknown"].includes(q.status) && (q.question.turnId === id || cites(q.repeats)))) labels.add({ sign: "?", label: "Open question", tone: "open" })
  const turning = r.decisiveMoments.find((d) => d.turnId === id)
  if (turning) labels.add({ sign: turning.direction === "up" ? "↑" : "↓", label: turning.direction === "up" ? "Turned up here" : "Turned down here", tone: "turning" })
  const moment = r.moments.find((m) => cites(m.move))
  if (moment) labels.add({ sign: "◆", label: moment.technique.replaceAll("_", " "), tone: "moment" })
  return [...labels]
}

export function transcriptPane(app: App, v: CallView): HTMLElement {
  const t = v.transcript
  if (!t) return h("div", null)
  const editing = app.view.get("editing") as string | undefined
  return h("section", { class: "transcript", "aria-label": "Transcript" },
    h("div", { class: "transcript__head" }, h("h2", null, "Transcript"),
      h("p", { class: "quiet" }, [plural(t.turns.length, "line"), t.unclearCount ? `${t.unclearCount} unclear` : null, t.revision > 1 ? `revision ${t.revision}` : null, t.speakerConfirmed ? "speakers checked" : "speakers not checked"].filter(Boolean).join(" · "))),
    h("ol", { class: "turns", "data-keep": "transcript" }, t.turns.map((turn) => (editing === turn.id && app.writable ? editor(app, v, turn) : line(app, v, turn)))))
}

function line(app: App, v: CallView, turn: Turn): HTMLElement {
  const notes = notesFor(v, turn.id)
  const checked = marksFor(v, turn)
  return h("li", { class: `turn turn--${turn.speaker}`, id: `turn-${turn.id}`, tabindex: "-1" },
    h("span", { class: "turn__time time" }, showClock(turn.startMs)),
    h("div", { class: "turn__body" },
      h("p", { class: "turn__who" }, speakerName(turn), turn.speakerConfidence === "low" && !v.transcript?.speakerConfirmed && h("span", { class: "quiet" }, " (Gemini wasn't sure)"),
        (checked.heard || checked.checked) && h("span", { class: "quiet" }, checked.heard ? " · you listened" : " · checked without audio")),
      h("p", { class: "turn__text", lang: "hi-Latn" }, turn.text),
      notes.length > 0 && h("p", { class: "turn__notes" }, notes.map((n) => h("span", { class: `note-${n.tone}` }, h("span", { "aria-hidden": "true" }, `${n.sign} `), n.label)))),
    app.writable && h("button", { type: "button", class: "turn__edit", on: { click: () => { app.view.set("editing", turn.id); void app.render().then(() => document.getElementById("edit-words")?.focus()) } } }, "Fix", spoken(` the line at ${showClock(turn.startMs)}`)))
}

const KEPT = { stands: "in your words", trimmed: "without what this line no longer supports" } as const
/** What a correction changed, in one message: "Saved. The review and the strategy stay, in your words." */
export function fixSaved({ review, strategy }: Edited, first = "Saved."): string {
  const say = (what: string, effect: Edited["strategy"], many = false) => {
    if (effect === "untouched") return ""
    if (effect === "withdrawn") return "The strategy quoted this line, so its advice has been withdrawn."
    return effect === "restored" ? `${what} ${many ? "have" : "has"} everything back.` : `${what} ${many ? "stay" : "stays"}, ${KEPT[effect]}.`
  }
  const rest = review === strategy ? [say("The review and the strategy", review, true)] : [say("The review", review), say("The strategy", strategy)]
  return [first, ...rest].filter(Boolean).join(" ")
}

function editor(app: App, v: CallView, turn: Turn): HTMLElement {
  const words = draft(h("textarea", { id: "edit-words", rows: 3, "aria-label": "Words", value: turn.text }))
  let speaker: Speaker = turn.speaker
  let other = turn.otherLabel ?? ""
  const label = draft(h("input", { type: "text", id: "edit-other", placeholder: "parent, spouse…", "aria-label": "Who is it?", value: other, hidden: speaker !== "other", on: { input: () => { other = label.value } } }))
  const who = draft(select<Speaker>("edit-speaker", [["counsellor", "You"], ["learner", "Learner"], ["other", "Someone else"], ["unknown", "Unclear"]], speaker, (s) => { speaker = s; label.hidden = s !== "other" }, "Speaker"))
  const close = () => app.view.delete("editing")
  const save = () => app.act(async () => {
    const result = await editTurn(app.ctx, v.call.id, turn.id, { text: words.value, speaker, otherLabel: speaker === "other" ? other.trim() || null : null })
    if (result.ok) {
      close()
      app.toast(fixSaved(result.value))
    }
    return result
  })
  return h("li", { class: "turn turn--editing", id: `turn-${turn.id}` },
    h("span", { class: "turn__time time" }, showClock(turn.startMs)),
    h("div", { class: "turn__body stack" }, words, h("div", { class: "row" }, who, label),
      h("div", { class: "actions" }, button("Save", () => void save(), "main"), button("Cancel", () => { close(); void app.render() }, "quiet"))))
}
