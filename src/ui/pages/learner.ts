/** One learner: the brief first, because that is what I need before I dial (§10.6). */
import type { BriefLine } from "../../domain/learner/brief"
import { isActive, topHypotheses } from "../../domain/learner/hypotheses"
import { questionStatus } from "../../domain/learner/questions"
import { inOrder, whenOf } from "../../domain/learner/merge"
import { promiseStateNow } from "../../domain/state"
import { fromIst, showClock, showDateTime, showDay, showDue, toIstIso } from "../../domain/time"
import { HYPOTHESIS_KINDS, type ContactStateKind, type LearnerHypothesis, type PromiseRecord, type TurnRef } from "../../domain/types"
import { BACKUP_NOTE, planLearnerDeletion, runDeletion } from "../../services/deletion"
import { dismissCue, learnerView, mergeQuestion, setContactState, setHypothesis, setPhone, setPromiseState, setQuestionStatus, updateLearner, type LearnerView } from "../../services/learners"
import type { App } from "../app"
import { button, chip, confirmDialog, CONTACT, draft, empty, field, humanise, integrityChip, scoreText, section, select } from "../components/common"
import { h } from "../dom"
import { nextStep } from "./calls"

export async function learnerPage(app: App, id: string): Promise<HTMLElement> {
  const v = await learnerView(app.ctx, id)
  if (!v) return h("div", { class: "empty" }, h("h1", null, "This learner isn't here any more"), h("p", null, h("a", { href: "#/learners" }, "Back to learners")))
  const { learner } = v
  return h("div", { class: "learner" },
    h("div", { class: "heading" }, h("h1", null, learner.alias, learner.displayName && h("small", null, learner.displayName), learner.phoneLast4 && h("small", { class: "time" }, `number ends ${learner.phoneLast4}`))),
    proposals(app, v), brief(v),
    h("div", { class: "columns" },
      h("div", null, questions(app, v), promises(app, v), v.stall && stall(v)),
      h("div", null, hypotheses(app, v), timeline(app, v))),
    app.writable && details(app, v))
}

/** "Mon 14 Dec, 06:42", which opens the call at that line. */
function source(v: LearnerView, ref: TurnRef): HTMLElement {
  const call = v.allCalls.find((c) => c.id === ref.callId)
  const turn = v.calls.find((c) => c.call.id === ref.callId)?.transcript.turns.find((t) => t.id === ref.turnId)
  return h("a", { href: `#/call/${ref.callId}${turn ? `/${turn.id}` : ""}`, class: "source" }, call ? showDay(whenOf(call)) : "call", turn && turn.startMs !== null && h("span", { class: "time" }, `, ${showClock(turn.startMs)}`))
}
/** One link per call: the first line in it. The full list is under "Guesses" and "Questions". */
const sources = (v: LearnerView, refs: readonly TurnRef[]) => [...new Map([...refs].reverse().map((r) => [r.callId, r])).values()].reverse().map((r) => source(v, r))

// ---------------------------------------------------------------- Contact state (§8.1)

function proposals(app: App, v: LearnerView): HTMLElement | null {
  if (!app.writable || !v.proposals.length) return null
  return h("div", null, v.proposals.map((p) => {
    const line = v.calls.find((c) => c.call.id === p.callId)?.transcript.turns.find((t) => t.id === p.turnId)?.text ?? p.hit.text
    return h("div", { class: "note note--warn", role: "status" },
      h("p", null, h("strong", null, `${CONTACT[p.state]}${p.channel ? ` (${p.channel})` : ""}? `), "They said: ", h("q", { lang: "hi-Latn" }, line), " ", source(v, p)),
      h("div", { class: "actions" }, button("Yes, set this", () => void app.act(() => setContactState(app.ctx, v.learner.id, { state: p.state, channel: p.channel, source: { callId: p.callId, turnId: p.turnId }, resumeAt: null, since: p.at }), "Saved. The brief follows it."), "main"),
        button("That's not what they meant", () => void app.act(() => dismissCue(app.ctx, v.learner.id, p.callId, p.turnId)))))
  }))
}

// ---------------------------------------------------------------- Brief

function brief(v: LearnerView): HTMLElement {
  const b = v.brief
  if (b.blocked) {
    return h("section", { class: "brief brief--blocked", "aria-label": "Before you call" }, h("h2", null, b.blocked.title), h("p", null, b.blocked.detail, " ", b.blocked.from && source(v, b.blocked.from)),
      h("p", { class: "quiet" }, "Relay shows no lines, no plan and no reminders for this learner."), b.verify.length > 0 && h("div", null, h("p", { class: "label" }, "Only for yourself"), h("ul", null, b.verify.map((x) => h("li", null, x)))))
  }
  const row = (label: string, lines: readonly BriefLine[], say = false) => (lines.length ? h("div", { class: "brief__row" }, h("dt", null, label), h("dd", null, lines.map((l) => h("div", { class: `brief__line brief__line--${l.tone}` },
    h("span", say ? { class: "say", lang: "hi-Latn" } : null, say ? `“${l.text}”` : humanise(l.text)), l.note && h("span", { class: "quiet" }, l.note), h("span", { class: "sources" }, sources(v, l.from)))))) : null)
  const unknown = v.calls.length > 0 && !b.why ? h("div", { class: "brief__row" }, h("dt", null, "Why"), h("dd", { class: "quiet" }, "Not known yet. Find out why they want this, and why now.")) : null
  const rows = [row("Why", b.why ? [b.why] : []) ?? unknown, row("Open", b.open), row("I owe", b.iOwe), row("They asked", b.asked), row("They owe", b.theyOwe), row("Read", b.read), row("Open with", b.opener ? [b.opener] : [], true), row("Ask", b.ask ? [b.ask] : [], true), row("Avoid", b.avoid)].filter((r) => r !== null)
  const strategy = inOrder(v.calls).at(-1)?.strategy
  const noQuestion = !strategy ? "Add strategy to the latest call to get a first question."
    : strategy.withdrawn || strategy.setAside.some((x) => x.part === "firstQuestion") ? "The strategy's first question went with a line you corrected. Ask for a new strategy to get another." : "The latest strategy has no first question. Ask again to get one."
  return h("section", { class: "brief", "aria-label": "Before you call" }, h("h2", null, "Before you call"), b.limit && h("p", { class: "note note--warn" }, b.limit), rows.length ? h("dl", null, rows) : empty("Nothing yet. The brief fills in once a call is reviewed."), !b.ask && rows.length > 0 && !b.limit && h("p", { class: "hint" }, noQuestion))
}

// ---------------------------------------------------------------- Questions, promises, guesses

function questions(app: App, v: LearnerView): HTMLElement {
  return section("Questions", v.records.questions.length ? h("ul", { class: "cards" }, v.records.questions.map((q) => {
    const status = questionStatus(q)
    const could = v.unsure.find((u) => u.questionId === q.id)?.couldBe ?? []
    return h("li", { class: "card" }, h("p", { class: "card__meta" }, h("strong", null, humanise(q.topic)), chip(humanise(status), status === "answered" ? "good" : status === "open" ? "open" : "plain"), q.mentions.length > 1 && chip(`In ${q.mentions.length} calls`, "open"), q.myOverride && h("span", { class: "quiet" }, "your word")),
      h("p", { lang: "hi-Latn" }, `“${q.quote}”`), h("p", { class: "sources" }, sources(v, q.mentions)),
      app.writable && could.length > 0 && h("div", { class: "note note--warn" }, h("p", null, "Is this the same as an earlier question?"), h("div", { class: "actions" }, could.map((id) => button(humanise(v.records.questions.find((x) => x.id === id)?.topic ?? "that one"), () => void app.act(async () => mergeQuestion(app.ctx, v.learner.id, q.id, id)))))),
      app.writable && h("div", { class: "actions" }, status !== "answered" ? button("Mark answered", () => void app.act(async () => setQuestionStatus(app.ctx, v.learner.id, q.id, "answered")), "quiet") : button("Still open", () => void app.act(async () => setQuestionStatus(app.ctx, v.learner.id, q.id, "open")), "quiet"), q.myOverride && button("Go by the calls", () => void app.act(async () => setQuestionStatus(app.ctx, v.learner.id, q.id, null)), "quiet")))
  })) : empty("No questions yet."))
}

function promises(app: App, v: LearnerView): HTMLElement {
  const now = app.ctx.nowMs()
  const list = (title: string, items: readonly PromiseRecord[]) => (items.length ? h("div", { class: "fact" }, h("h3", null, title), h("ul", { class: "cards" }, items.map((p) => {
    const state = promiseStateNow(p, now)
    const set = (s: PromiseRecord["myState"]) => () => void app.act(async () => setPromiseState(app.ctx, v.learner.id, p.id, s))
    return h("li", { class: "card" }, h("p", { class: "card__meta" }, h("strong", null, p.action), chip(state === "overdue" ? "Past due" : p.basis === "request" && state !== "done" ? "They asked" : humanise(state), state === "done" ? "good" : state === "overdue" ? "warn" : "plain")),
      h("p", { class: "quiet" }, p.completion ? p.completion.how === "me" ? "You marked it done." : ["They said it was done. ", p.completion.evidence && source(v, p.completion.evidence)] : p.dueAt ? `Due ${showDue(p.dueAt)}${state === "overdue" ? ". Nothing shows whether it was done." : ""}` : p.dueWords ? `"${p.dueWords}", no exact time` : "No time was given", " ", source(v, p.source)),
      app.writable && h("div", { class: "actions" }, state !== "done" ? button("Done", set("done")) : null, state !== "cancelled" && state !== "done" ? button("Not needed", set("cancelled"), "quiet") : null, p.myState && button("Undo", set(null), "quiet")))
  }))) : null)
  const mine = v.records.promises.filter((p) => p.owner === "counsellor")
  const theirs = v.records.promises.filter((p) => p.owner !== "counsellor")
  return section("Promises", list("You", mine), list("They", theirs), !v.records.promises.length && empty("Nothing promised yet."))
}

const KIND: Record<LearnerHypothesis["kind"], string> = { motive: "What drives them", fear: "What worries them", decision_maker: "Who else decides", constraint: "What limits them", objection_next: "Likely next objection", awareness_stage: "How ready they are" }

function hypotheses(app: App, v: LearnerView): HTMLElement {
  const all = v.records.hypotheses
  const card = (x: LearnerHypothesis) => {
    const set = (mine: LearnerHypothesis["mine"]) => () => void app.act(async () => setHypothesis(app.ctx, v.learner.id, x.id, mine))
    return h("li", { class: "card" }, h("p", { class: "card__meta" }, h("strong", null, x.statement), chip(x.status === "confirmed" ? (x.confirmedBy === "me" ? "You confirmed" : "They said so") : x.status === "contradicted" ? "Contradicted" : x.status === "retired" ? "Retired" : `${Math.round(x.confidence * 100)}% sure`, x.status === "confirmed" ? "good" : x.status === "contradicted" ? "open" : "plain")),
      h("ul", { class: "lines" }, x.evidence.map((e) => h("li", null, e.direction === "contradicts" ? h("span", { class: "against" }, "Against: ") : "", h("q", { lang: "hi-Latn" }, e.quote), " ", source(v, e)))),
      app.writable && h("div", { class: "actions" }, x.mine ? button("Undo", set(null), "quiet") : [isActive(x) && x.status !== "confirmed" && button("Yes, that's right", set({ status: "confirmed", statement: null }), "quiet"), isActive(x) && button("No, drop it", set({ status: "retired", statement: null }), "quiet")]))
  }
  const active = HYPOTHESIS_KINDS.map((kind) => ({ kind, list: topHypotheses(all, kind) })).filter((g) => g.list.length)
  const past = all.filter((x) => !isActive(x))
  return section("Guesses about them", h("p", { class: "quiet" }, "They move only on what the learner says, or what you decide."), active.length ? active.map((g) => h("div", { class: "fact" }, h("h3", null, KIND[g.kind]), h("ul", { class: "cards" }, g.list.map(card)))) : empty("None yet."),
    past.length > 0 && h("details", null, h("summary", null, `Contradicted or retired (${past.length})`), h("ul", { class: "cards" }, past.map(card))))
}

// ---------------------------------------------------------------- Timeline and stall

function timeline(app: App, v: LearnerView): HTMLElement {
  const calls = [...v.allCalls].sort((a, b) => Date.parse(whenOf(b)) - Date.parse(whenOf(a)))
  return section("Calls", h("ul", { class: "timeline" }, calls.map((c) => h("li", null, h("a", { href: `#/call/${c.id}`, class: "time" }, showDateTime(whenOf(c))), h("span", null, humanise(c.purposeOverride ?? c.purpose ?? "Not reviewed yet")), c.summary && h("span", { class: "row" }, ([["Counselling", c.summary.A], ["Influence", c.summary.B]] as const).map(([label, score]) => score !== null && h("span", null, h("span", { class: "quiet" }, `${label} `), scoreText(score))), integrityChip(c.summary.integrity)), app.writable && nextStep(c)?.urgent && chip(nextStep(c)?.label ?? "", "warn")))))
}

function stall(v: LearnerView): HTMLElement | null {
  const s = v.stall
  if (!s) return null
  const ref = (label: string, x: (TurnRef & { quote: string }) | null) => (x ? h("p", null, h("strong", null, `${label}: `), h("q", { lang: "hi-Latn" }, x.quote), " ", source(v, x)) : null)
  return section("Where it stalled", h("p", null, s.verdict), h("p", null, chip(s.label === "within_my_control" ? "Within your control" : s.label === "external" ? "Outside your control" : "Unknown", s.label === "within_my_control" ? "warn" : "plain")), ref("Last real exchange", s.lastTwoWay), ref("Their last clear request", s.lastRequest), ref("First open question", s.firstUnanswered), s.since.map((x) => h("p", { class: "quiet" }, x)), s.alternative && h("p", { class: "quiet" }, `It may not be about you: ${s.alternative}`))
}

// ---------------------------------------------------------------- Details I keep about them

function details(app: App, v: LearnerView): HTMLElement {
  const l = v.learner
  const name = draft(h("input", { type: "text", id: "name", value: l.displayName ?? "", maxlength: 80, autocomplete: "off" }))
  const phone = draft(h("input", { type: "text", id: "phone", inputmode: "tel", autocomplete: "off", placeholder: l.phoneLast4 ? `Saved, ends ${l.phoneLast4}` : "10 digits" }))
  const notes = draft(h("textarea", { id: "notes", rows: 3, value: l.notes }))
  const hide = draft(h("input", { type: "text", id: "hide", autocomplete: "off", maxlength: 80 }))
  const c = l.contactState
  const until = h("input", { type: "date", id: "until", value: c.resumeAt?.slice(0, 10) ?? "" })
  const channel = draft(h("input", { type: "text", id: "channel", value: c.channel ?? "WhatsApp", maxlength: 30 }))
  const setState = (state: ContactStateKind) => app.act(() => setContactState(app.ctx, l.id, { state, channel: state === "channel_only" ? channel.value.trim() || "WhatsApp" : null, source: "me", resumeAt: null }), "Saved. The brief follows it.")
  const date = () => {
    const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(until.value)
    return m ? toIstIso(fromIst(Number(m[1]), Number(m[2]), Number(m[3]))) : null
  }
  return h("details", { class: "block" }, h("summary", null, "Details, privacy and contact"),
    h("div", { class: "columns" },
      h("div", { class: "stack" }, field("Name", name, "Encrypted. Hidden from any text sent to Gemini."), field("Phone number", phone, "Used only to recognise recordings. Relay keeps a one-way code and the last 4 digits, not the number."), field("Your notes", notes),
        h("div", { class: "actions" }, button("Save", () => void app.act(async () => { if (phone.value.trim()) { const p = await setPhone(app.ctx, l.id, phone.value); if (!p.ok) return p; phone.value = "" } return updateLearner(app.ctx, l.id, { displayName: name.value.trim() || null, notes: notes.value }) }, "Saved."), "main"))),
      h("div", { class: "stack" }, field("Contact", select<ContactStateKind>("contact", (Object.entries(CONTACT) as [ContactStateKind, string][]), c.state, (s) => void setState(s))),
        c.state === "pause" && h("div", { class: "row" }, field("Try again on", until), button("Set date", () => void app.act(async () => { const resumeAt = date(); return resumeAt ? setContactState(app.ctx, l.id, { ...c, resumeAt }) : { ok: false, message: "Choose a date first." } }))),
        c.state === "channel_only" && h("div", { class: "row" }, field("Channel", channel), button("Save channel", () => void setState("channel_only"))),
        h("div", null, h("h3", null, "Also hide from Gemini"), l.hidden.length > 0 && h("ul", { class: "tags" }, l.hidden.map((x) => h("li", null, x.text, button("Remove", () => void app.act(() => updateLearner(app.ctx, l.id, { hidden: l.hidden.filter((y) => y !== x) })), "quiet", { "aria-label": `Stop hiding ${x.text}` })))),
          h("div", { class: "row" }, field("A name or address", hide), button("Hide as a name", () => void addHidden("LEARNER")), button("Hide as an address", () => void addHidden("ADDRESS")))),
        h("div", { class: "actions" }, button("Delete this learner", () => void remove(), "danger")))))

  async function addHidden(as: "LEARNER" | "ADDRESS") {
    const text = hide.value.trim()
    if (text) await app.act(async () => { const r = await updateLearner(app.ctx, l.id, { hidden: [...l.hidden, { text, as }] }); if (r.ok) hide.value = ""; return r }, "It will be hidden from now on.")
  }
  async function remove() {
    const plan = await planLearnerDeletion(app.ctx, l.id)
    if (!plan || !(await confirmDialog(plan.title, [h("p", null, "This removes, for good:"), h("ul", null, plan.lines.map((x) => h("li", null, `${x.count} ${x.label}`))), h("p", { class: "hint" }, BACKUP_NOTE)], "Delete"))) return
    if (await app.act(() => runDeletion(app.ctx, { kind: "learner", id: l.id }), "Deleted.")) app.go("#/learners")
  }
}
