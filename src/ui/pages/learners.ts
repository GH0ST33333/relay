/** Everyone I've spoken to, with what's still open between us. */
import { showDay } from "../../domain/time"
import { learnerRows, type LearnerRow } from "../../services/learners"
import type { App } from "../app"
import { chip, CONTACT, plural } from "../components/common"
import { h } from "../dom"

export async function learnersPage(app: App): Promise<HTMLElement> {
  const all = await learnerRows(app.ctx)
  const body = h("tbody", null)
  const count = h("p", { class: "quiet", role: "status" })
  const draw = (query: string) => {
    const q = query.trim().toLowerCase()
    const shown = all.filter(({ learner: l }) => !q || [l.alias, l.displayName, l.phoneLast4, l.notes].filter(Boolean).join(" ").toLowerCase().includes(q))
    body.replaceChildren(...shown.map(row))
    count.textContent = q ? `${plural(shown.length, "learner")} match "${query.trim()}"` : plural(all.length, "learner")
  }
  const search = h("input", { type: "search", id: "search-learners", placeholder: "Search learners", "aria-label": "Search learners", value: String(app.view.get("search-learners") ?? ""), on: { input: () => { app.view.set("search-learners", search.value); draw(search.value) } } })
  draw(search.value)
  if (!all.length) return h("div", null, h("div", { class: "heading" }, h("h1", null, "Learners")), h("div", { class: "empty" }, h("p", null, "No learners yet. They're added when you import a call.")))
  return h("div", null, h("div", { class: "heading" }, h("h1", null, "Learners"), search), count,
    h("div", { class: "table-wrap" }, h("table", { class: "calls" },
      h("thead", null, h("tr", null, h("th", { scope: "col" }, "Learner"), h("th", { scope: "col" }, "Last call"), h("th", { scope: "col", class: "num" }, "Calls"), h("th", { scope: "col", class: "num" }, "Open questions"), h("th", { scope: "col" }, "You owe"), h("th", { scope: "col" }, "Contact"))), body)))
}

function row({ learner: l, lastCall, calls, openQuestions, iOwe, pastDue }: LearnerRow): HTMLElement {
  const { state } = l.contactState
  return h("tr", null,
    h("th", { scope: "row" }, h("a", { href: `#/learner/${l.id}` }, l.alias), l.displayName && h("small", null, l.displayName)),
    h("td", { class: "time", "data-label": "Last call" }, lastCall ? showDay(lastCall) : "–"), h("td", { class: "num", "data-label": "Calls" }, calls), h("td", { class: openQuestions ? "num" : "num blank", "data-label": "Open questions" }, openQuestions || "–"),
    h("td", { class: iOwe ? null : "blank", "data-label": "You owe" }, pastDue ? chip(`${pastDue} past due`, "warn") : iOwe || "–"),
    h("td", { class: state === "open" ? "blank" : null, "data-label": "Contact" }, state === "open" ? "–" : chip(CONTACT[state], state === "opt_out" ? "bad" : "warn")))
}
