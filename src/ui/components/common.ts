/** Small pieces every page uses. */
import type { ContactStateKind, IntegrityStatus, Learner } from "../../domain/types"
import { h, spoken, type Props } from "../dom"

type Look = "plain" | "main" | "quiet" | "danger"

export const button = (label: string, onClick: () => void, look: Look = "plain", more: Props = {}) =>
  h("button", { type: "button", class: `button${look === "plain" ? "" : ` button--${look}`}`, on: { click: onClick }, ...more }, label)

export const banner = (text: string, ...actions: HTMLElement[]) => h("div", { class: "banner", role: "status" }, h("p", null, text), ...actions)

export const section = (title: string, ...children: Parameters<typeof h>[2][]) => h("section", { class: "block" }, h("h2", null, title), ...children)

export const empty = (text: string) => h("p", { class: "none" }, text)

/** §9.4 bands. The shape says the same as the colour, for anyone who can't tell the colours apart. */
const SHAPE = { green: ["▲", "strong"], amber: ["■", "fair"], red: ["▼", "low"] } as const
export const bandOf = (score: number): keyof typeof SHAPE => (score >= 85 ? "green" : score >= 70 ? "amber" : "red")

export function scoreText(score: number | null, label?: string): HTMLElement {
  if (score === null) return h("span", { class: "score score--none" }, "–", spoken(`${label ? `${label}: ` : ""}no score`))
  const tone = bandOf(score)
  const [shape, word] = SHAPE[tone]
  return h("span", { class: `score score--${tone}` }, h("span", { class: "score__shape", "aria-hidden": "true" }, shape), String(Math.round(score)), spoken(`${label ? ` ${label},` : ""} ${word}`))
}

const INTEGRITY: Record<IntegrityStatus, [string, string, string]> = {
  clean: ["✓", "Clean", "good"], penalties: ["−", "Penalties", "warn"], flagged: ["⚑", "Flagged", "bad"], pending: ["?", "Flag to decide", "warn"], review: ["•", "Worth a look", "plain"],
}
export function integrityChip(status: IntegrityStatus): HTMLElement {
  const [sign, label, tone] = INTEGRITY[status]
  return h("span", { class: `chip chip--${tone}` }, h("span", { "aria-hidden": "true" }, sign), label)
}

export const chip = (label: string, tone: "plain" | "good" | "warn" | "bad" | "learner" | "open" = "plain") => h("span", { class: `chip chip--${tone}` }, label)

/**
 * For anything I type or pick before saving: a redraw keeps it (App.remember). The saved value is noted on the control, so
 * once it's saved, or changed somewhere else, the new value wins.
 */
export function draft<T extends HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(control: T): T {
  control.dataset.draft = control.value
  return control
}

let ids = 0
/** A labelled control. `hint` sits under it and is read out with it. */
export function field(label: string, control: HTMLElement, hint?: string | null): HTMLElement {
  const id = control.id || `f${++ids}`
  control.id = id
  const note = hint ? h("span", { class: "hint", id: `${id}-hint` }, hint) : null
  if (note) control.setAttribute("aria-describedby", note.id)
  return h("div", { class: "field" }, h("label", { for: id }, label), control, note)
}

export function checkbox(id: string, label: string, checked: boolean, onChange: (checked: boolean) => void): HTMLElement {
  const box = h("input", { type: "checkbox", id, checked, on: { change: () => onChange(box.checked) } })
  return h("div", { class: "check" }, box, h("label", { for: id }, label))
}

export function select<T extends string>(id: string, options: readonly (readonly [T, string])[], value: T, onChange: (value: T) => void, label?: string): HTMLSelectElement {
  const el = h("select", { id, "aria-label": label ?? null, on: { change: () => onChange(el.value as T) } }, options.map(([v, text]) => h("option", { value: v, selected: v === value }, text)))
  return el
}

/** Asks before something that can't be undone. Resolves true only if I choose to go on. */
export function confirmDialog(title: string, body: Parameters<typeof h>[2][], action: string): Promise<boolean> {
  return new Promise((resolve) => {
    const finish = (answer: boolean) => {
      dialog.close()
      dialog.remove()
      resolve(answer)
    }
    const dialog = h("dialog", { "aria-labelledby": "dialog-title", on: { cancel: (e) => { e.preventDefault(); finish(false) } } },
      h("h2", { id: "dialog-title" }, title), ...body,
      h("div", { class: "actions" }, button("Cancel", () => finish(false)), button(action, () => finish(true), "danger")))
    document.body.append(dialog)
    dialog.showModal()
  })
}

export const humanise = (text: string) => {
  const words = text.replaceAll("_", " ")
  return words.charAt(0).toUpperCase() + words.slice(1)
}
export const CONTACT: Record<ContactStateKind, string> = { open: "Open", opt_out: "Don't contact", pause: "Paused until I set a date", learner_initiative: "They'll contact me", channel_only: "One channel only" }

/** How a learner reads in a list to choose from. */
export const learnerName = (l: Learner) => [l.alias, l.displayName, l.phoneLast4 && `…${l.phoneLast4}`].filter(Boolean).join(" · ")
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
