/** Every call, newest first, with the one thing each needs next. */
import type { Call, Learner } from "../../domain/types"
import { showDateTime, showDuration } from "../../domain/time"
import { listCalls } from "../../services/calls"
import { listLearners } from "../../services/learners"
import type { App } from "../app"
import { chip, humanise, integrityChip, plural, scoreText } from "../components/common"
import { longTable } from "../components/longtable"
import { h, spoken } from "../dom"

type Next = { label: string; urgent: boolean }

export function nextStep(call: Call): Next | null {
  switch (call.status) {
    case "imported":
    case "awaiting_review": return { label: call.latestTranscriptId ? "Ask for the review" : "Send to Gemini", urgent: true }
    case "answer_pasted":
    case "validating": return { label: "Finish checking the answer", urgent: true }
    case "validation_failed": return { label: "Ask Gemini again", urgent: true }
    case "needs_speaker_check": return { label: "Check who is speaking", urgent: true }
    case "stale": return { label: "Review again after your correction", urgent: true }
    case "reviewed": return call.summary?.integrity === "pending" ? { label: "Decide a flag", urgent: true } : call.learnerId ? null : { label: "Link to a learner", urgent: false }
    default: return null
  }
}

/** `inPlace`: the page is already on screen and is only being redrawn. */
export async function callsPage(app: App, inPlace: boolean): Promise<HTMLElement> {
  const [calls, learners] = await Promise.all([listCalls(app.ctx), listLearners(app.ctx)])
  const who = new Map(learners.map((l) => [l.id, l]))
  const entries = calls.map((c) => ({ row: row(c, who.get(c.learnerId ?? "")), words: haystack(c, who.get(c.learnerId ?? "")) }))
  const table = longTable(entries.map((e) => e.row), inPlace)
  const count = h("p", { class: "quiet", role: "status" })
  const draw = (query: string) => {
    const q = query.trim().toLowerCase()
    const shown = entries.filter((e) => e.words.includes(q))
    table.show(shown.map((e) => e.row))
    count.textContent = q ? `${plural(shown.length, "call")} match "${query.trim()}"` : plural(calls.length, "call")
  }
  const search = h("input", { type: "search", id: "search", placeholder: "Search calls", "aria-label": "Search calls", value: String(app.view.get("search") ?? ""), on: { input: () => { app.view.set("search", search.value); draw(search.value) } } })
  draw(search.value)

  return h("div", null,
    h("div", { class: "heading" }, h("h1", null, "Calls"), calls.length > 0 && search),
    calls.length
      ? [count, h("div", { class: "table-wrap" }, h("table", { class: "calls" },
        h("thead", null, h("tr", null, ["When", "Learner", "Length", "Kind", "Main concern"].map((t) => h("th", { scope: "col" }, t)), ["Counselling", "Influence", "Call"].map((t) => h("th", { scope: "col", class: "num" }, t)), h("th", { scope: "col" }, "Integrity"), h("th", { scope: "col" }, "Next"))),
        ...table.parts))]
      : h("div", { class: "empty" }, h("p", null, "No calls yet."), app.demo ? null : h("p", null, h("a", { class: "button button--main", href: "#/import" }, "Import a call"))),
  )
}

const haystack = (c: Call, l: Learner | undefined) =>
  [l?.alias, l?.displayName, c.summary?.mainConcern, humanise(c.purposeOverride ?? c.purpose ?? ""), showDateTime(c.startedAt), c.tags.join(" "), c.source.fileName].filter(Boolean).join(" ").toLowerCase()

function row(c: Call, l: Learner | undefined): HTMLTableRowElement {
  const next = nextStep(c)
  const s = c.summary
  const sample = c.source.fileName?.startsWith("SAMPLE") ? c.source.fileName.replace(/^SAMPLE \w+ /, "") : null
  /** On a phone each row becomes a small card, so a cell carries its own label and an empty one is left out. */
  const cell = (label: string, value: Node | string | null | undefined, look = "") => h("td", { class: `${look}${value ? "" : " blank"}`.trim() || null, "data-label": label }, value ?? "–")
  const score = (label: string, value: number | null | undefined) => h("td", { class: `num${value === null || value === undefined ? " blank" : ""}`, "data-label": label }, scoreText(value ?? null, label))
  return h("tr", null,
    h("td", { class: "time" }, showDateTime(c.startedAt)),
    h("th", { scope: "row" }, h("a", { href: `#/call/${c.id}` }, l?.alias ?? "Not linked", spoken(`, call on ${showDateTime(c.startedAt)}`)), l?.displayName && h("small", null, l.displayName), sample && h("small", null, `Sample: ${sample}`)),
    cell("Length", showDuration(c.durationSec), "time"),
    cell("Kind", c.purpose || c.purposeOverride ? humanise(c.purposeOverride ?? c.purpose ?? "") : null, "kind"),
    cell("Main concern", s?.mainConcern ? humanise(s.mainConcern) : null),
    score("Counselling", s?.A), score("Influence", s?.B), score("Call", s?.callScore),
    cell("Integrity", s ? integrityChip(s.integrity) : null),
    cell("Next", next ? (next.urgent ? chip(next.label, "warn") : h("span", { class: "quiet" }, next.label)) : h("span", { class: "quiet" }, "Done")),
  )
}
