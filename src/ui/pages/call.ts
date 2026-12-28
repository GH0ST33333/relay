/** One call: the exchange until there is a review, then what I missed, what to keep and what to say next. */
import { showDateTime, showDuration } from "../../domain/time"
import { purposeOf } from "../../domain/review"
import { rolesOk } from "../../domain/score"
import { verificationQueue } from "../../domain/validate/queue"
import type { CallPurpose, Evidence, ExchangeStage, Turn } from "../../domain/types"
import { callView, confirmSpeakers, linkLearner, setPurpose, swapAllSpeakers, updateCall, type CallView } from "../../services/calls"
import { BACKUP_NOTE, planCallDeletion, runDeletion } from "../../services/deletion"
import { getLearner, learnerRows, newLearner } from "../../services/learners"
import { wrongRecording } from "../../services/review"
import type { App } from "../app"
import { banner, button, confirmDialog, humanise, integrityChip, learnerName, scoreText, select } from "../components/common"
import { exchangePanel, lastResult, resultPanel } from "../components/exchange"
import { atTimes, quotes } from "../components/evidence"
import { transcriptPane } from "../components/transcript"
import { h } from "../dom"
import { checkTab, flagsTab, learnerTab, promisesTab, questionsTab, rawTab, scoresTab, strategistTab } from "./call-tabs"

const PURPOSES: [CallPurpose, string][] = (["full_counselling", "follow_up", "fee_clarification", "document_or_admin", "meeting", "other", "wrong_number", "no_conversation"] as const).map((p) => [p, humanise(p)])

export async function callPage(app: App, id: string): Promise<HTMLElement> {
  const v = await callView(app.ctx, id)
  if (!v) return h("div", { class: "empty" }, h("h1", null, "This call isn't here any more"), h("p", null, h("a", { href: "#/calls" }, "Back to calls")))
  document.title = "Relay"
  return h("div", { class: "call" }, await heading(app, v), ...(await body(app, v)))
}

async function heading(app: App, v: CallView): Promise<HTMLElement> {
  const { call, learner, review } = v
  const s = review?.computed
  const more = h("details", { class: "menu" }, h("summary", null, "More"), h("div", { class: "menu__list" },
    review && button("Wrong recording", () => void undoRecording(app, v)),
    review && button("Review again", () => { app.view.set(`stage:${call.id}`, v.transcript?.speakerConfirmed ? "review_text" : "review"); void app.render() }),
    v.transcript && button("You and the learner are swapped", () => void app.act(() => swapAllSpeakers(app.ctx, call.id), "Swapped. The review has been checked again.")),
    learner && button("Move to another learner", () => { app.view.set(`relink:${call.id}`, true); void app.render() }),
    button(call.excludeFromStats ? "Count this call again" : "Leave out of comparisons", () => void app.act(() => updateCall(app.ctx, call.id, { excludeFromStats: !call.excludeFromStats }))),
    button("Delete call", () => void deleteCall(app, v), "danger")))
  return h("div", { class: "call__head" },
    h("div", null,
      h("h1", null, learner ? h("a", { href: `#/learner/${learner.id}` }, learner.alias) : "Not linked", learner?.displayName && h("small", null, learner.displayName)),
      h("p", { class: "call__facts" }, h("span", { class: "time" }, showDateTime(call.startedAt)), h("span", { class: "time" }, showDuration(call.durationSec)),
        review && app.writable ? select<CallPurpose>("purpose", PURPOSES, purposeOf(call, review), (p) => void app.act(() => setPurpose(app.ctx, call.id, p === review.purpose ? null : p), "Saved. Scores were worked out again for this kind of call."), "Kind of call") : review && humanise(purposeOf(call, review)),
        call.excludeFromStats && "left out of comparisons")),
    s && h("div", { class: "board" },
      figure("Counselling", scoreText(s.A.score, "Counselling"), s.A.coverage), figure("Influence", scoreText(s.adjustedB, "Influence"), s.B.coverage),
      v.settings.showCallScore && figure(s.capped ? "Call, capped" : "Call", scoreText(s.callScore, "Call")), h("div", { class: "board__chip" }, integrityChip(s.integrity))),
    app.writable && more)
}

const figure = (label: string, value: HTMLElement, coverage?: number | null) =>
  h("div", { class: "figure" }, h("span", { class: "figure__label" }, label), value, coverage !== undefined && coverage !== null && h("span", { class: "figure__note" }, `${Math.round(coverage * 100)}% covered`))

async function body(app: App, v: CallView): Promise<HTMLElement[]> {
  const stage = app.view.get(`stage:${v.call.id}`) as ExchangeStage | undefined
  const notices = await noticesFor(app, v)
  if (!v.review) {
    const first: ExchangeStage = v.transcript ? "review_text" : stage ?? (v.settings.defaultMode === "transcribe_first" ? "transcribe" : "review")
    const waiting = v.transcript && !v.transcript.speakerConfirmed
    const panel = waiting ? null : h("div", { class: "narrow" }, !v.transcript && modePicker(app, v, first), await exchangePanel(app, v, first))
    return [...notices, ...(v.transcript ? [h("div", { class: "split" }, transcriptPane(app, v), h("div", { class: "rail", "data-keep": "rail" }, panel ?? h("p", { class: "none" }, "Check the speakers and any wrong words on the left first. The review is judged on them.")))] : panel ? [panel] : [])]
  }
  const again = stage === "review" || stage === "review_text"
  return [...notices, h("div", { class: "split" }, transcriptPane(app, v),
    h("div", { class: "rail", "data-keep": "rail" },
      again ? h("div", null, button("Back to the review", () => { app.view.delete(`stage:${v.call.id}`); void app.render() }, "quiet"), await exchangePanel(app, v, stage)) : [summary(v), await tabs(app, v)]))]
}

/** §6.1. Review is the usual way; Transcribe first is for hard audio. */
function modePicker(app: App, v: CallView, stage: ExchangeStage): HTMLElement {
  const pick = (to: ExchangeStage) => { app.view.set(`stage:${v.call.id}`, to); void app.render() }
  const option = (to: ExchangeStage, title: string, text: string) => h("button", { type: "button", class: "option", "aria-pressed": String(stage === to), on: { click: () => pick(to) } }, h("strong", null, title), h("span", null, text))
  return h("div", { class: "options", role: "group", "aria-label": "How to review this call" },
    option("review", "Review", "One Gemini reply: transcript and review together."), option("transcribe", "Transcribe first", "Two replies. For noisy calls, or three people: you check the words before the review."))
}

async function noticesFor(app: App, v: CallView): Promise<HTMLElement[]> {
  const list: HTMLElement[] = []
  const result = lastResult(app, v.call.id)
  if (result?.kind === "accepted") list.push(resultPanel(app, v, v.packet, result))
  if (!app.writable) return list
  if (!v.learner || app.view.has(`relink:${v.call.id}`)) list.push(await linkBanner(app, v))
  if (v.transcript && !v.transcript.speakerConfirmed) {
    const sure = rolesOk(v.transcript)
    list.push(banner(sure ? "Check that the speaker labels are right." : "Gemini wasn't sure who is speaking, so there are no scores until you confirm.",
      button("Speakers are right", () => void app.act(() => confirmSpeakers(app.ctx, v.call.id), "Speakers confirmed."), "main"), button("Swap you and the learner", () => void app.act(() => swapAllSpeakers(app.ctx, v.call.id)))))
  }
  if (v.review?.stale) list.push(banner(outdatedNote(v.review.outdated ?? [], v.transcript?.turns ?? []), button("Ask for a new review", () => { app.view.set(`stage:${v.call.id}`, v.transcript?.speakerConfirmed ? "review_text" : "review"); void app.render() })))
  return list
}

function outdatedNote(lines: readonly string[], turns: readonly Turn[]): string {
  const which = lines.length > 3 ? `${lines.length} lines this review relied on` : lines.length ? `what was said at ${atTimes(lines.join(", "), turns)}, and this review relied on it` : "a line this review relied on"
  return `You corrected ${which}. What no longer holds has been removed. Gemini can judge the corrected transcript again.`
}

async function linkBanner(app: App, v: CallView): Promise<HTMLElement> {
  const rows = await learnerRows(app.ctx)
  const close = () => app.view.delete(`relink:${v.call.id}`)
  const from = v.learner
  const link = (work: () => ReturnType<typeof linkLearner>) => app.act(async () => {
    const result = await work()
    if (!result.ok) return result
    close()
    const left = from && (rows.find((r) => r.learner.id === from.id)?.calls ?? 0) <= 1
    app.toast(left ? `Moved. ${from.alias} has no calls now, so you can delete it on its page.` : from ? "Moved." : "Linked.")
    return result
  })
  const pick = select("link-learner", [["", "Choose a learner"], ...rows.filter((r) => r.learner.id !== from?.id).map((r) => [r.learner.id, learnerName(r.learner)] as const)], "", (id) => void link(async () => {
    const learner = await getLearner(app.ctx, id)
    return learner ? linkLearner(app.ctx, v.call.id, learner) : { ok: false, code: "missing", message: "That learner no longer exists.", detail: "" }
  }), "Learner")
  return banner(from ? `Whose call is this? It's under ${from.alias} now.` : "This call isn't linked to a learner, so it has no brief.", pick, button("Somebody new", () => void link(async () => linkLearner(app.ctx, v.call.id, await newLearner(app.ctx), true))),
    ...(from ? [button("Cancel", () => { close(); void app.render() }, "quiet")] : []))
}

/** What I need in the first 30 seconds: one thing done well, one to fix, the line to use, all in their words. */
function summary(v: CallView): HTMLElement {
  const { coaching } = v.review ?? {}
  if (!coaching) return h("div", null)
  const keep = coaching.keep[0]
  const fix = coaching.fix[0]
  const turns = v.transcript?.turns ?? []
  /** Their line just before mine, or the first one after it, so each point rests on something the learner said. */
  const theirs = (turnId: string | undefined, side: "before" | "after") => {
    const at = turns.findIndex((t) => t.id === turnId)
    const near = at < 0 ? [] : side === "before" ? turns.slice(0, at).reverse() : turns.slice(at + 1)
    const t = near.find((x) => x.speaker === "learner" || x.speaker === "other")
    return t ? [{ turnId: t.id, quote: t.text, role: t.speaker as "learner" | "other" }] : []
  }
  const pair = (evidence: readonly Evidence[] | undefined, side: "before" | "after") => {
    const mine = evidence?.find((e) => e.role === "counsellor")
    if (!evidence || !mine) return quotes(v, evidence?.slice(0, 1) ?? [])
    const other = evidence.filter((e) => e.role !== "counsellor").slice(0, 1)
    const reply = other.length ? other : theirs(mine.turnId, side)
    return quotes(v, side === "before" ? [...reply, mine] : [mine, ...reply])
  }
  const open = coaching.thirtySecond.openQuestion ?? v.review?.questions.find((q) => q.status === "open")?.question.quote ?? null
  return h("section", { class: "summary", "aria-label": "In 30 seconds" },
    h("div", { class: "summary__part" }, h("h2", null, "Keep"), h("p", null, coaching.thirtySecond.strongest || "Nothing stood out."), keep && pair(keep.evidence, "after")),
    h("div", { class: "summary__part" }, h("h2", null, "Fix"), h("p", null, coaching.thirtySecond.fix || "Nothing to fix here."), fix && pair(fix.evidence, "before"), fix && h("p", { class: "say" }, h("span", { class: "label" }, "Say next time"), h("span", { lang: "hi-Latn" }, `“${fix.betterLine}”`))),
    open && h("p", { class: "summary__open" }, h("span", { class: "label" }, "Still open"), open))
}

/** A new tab starts at its own top, not halfway down where the last one was left. */
function toTop(tabs: HTMLElement | null) {
  const rail = tabs?.closest<HTMLElement>(".rail")
  if (!tabs || !rail) return
  const scrolls = rail.scrollHeight > rail.clientHeight + 1 && getComputedStyle(rail).overflowY === "auto"
  const line = scrolls ? rail.getBoundingClientRect().top : document.querySelector(".top")?.getBoundingClientRect().bottom ?? 0
  const above = line - tabs.getBoundingClientRect().top
  if (above <= 0) return
  if (scrolls) rail.scrollTop -= above
  else window.scrollBy(0, -above)
}

type Tab = { key: string; label: string; count?: number; draw: () => HTMLElement | Promise<HTMLElement> }

async function tabs(app: App, v: CallView): Promise<HTMLElement> {
  const review = v.review
  if (!review || !v.transcript) return h("div", null)
  const queue = verificationQueue(v.transcript, review, v.checks)
  const undecided = review.flags.filter((f) => f.severity === "hard" && ["candidate", "needs_audio_check", "needs_source"].includes(f.state)).length
  const list: Tab[] = [
    { key: "check", label: "Check", count: queue.length, draw: () => checkTab(app, v, queue) }, { key: "scores", label: "Scores", draw: () => scoresTab(app, v) }, { key: "learner", label: "Learner", draw: () => learnerTab(app, v) },
    { key: "strategist", label: "Strategist", draw: () => strategistTab(app, v) }, { key: "questions", label: "Questions", count: review.questions.filter((q) => q.status !== "answered" && q.status !== "withdrawn").length, draw: () => questionsTab(v) },
    { key: "promises", label: "Promises", draw: () => promisesTab(app, v) }, { key: "flags", label: "Flags", count: undecided, draw: () => flagsTab(app, v) }, { key: "raw", label: "Raw", draw: () => rawTab(app, v) },
  ]
  const key = `tab:${v.call.id}`
  const fallback = undecided ? "flags" : "scores"
  const current = list.find((t) => t.key === (app.view.get(key) ?? fallback)) ?? list[0]
  const choose = (tab: Tab, focus = false) => {
    app.view.set(key, tab.key)
    void app.render().then(() => {
      if (focus) document.getElementById(`tab-${tab.key}`)?.focus({ preventScroll: true })
      toTop(document.getElementById("review-tabs"))
    })
  }
  const bar = h("div", {
    class: "tabs", role: "tablist", "aria-label": "Review", on: {
      keydown: (e) => {
        const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0
        const at = list.findIndex((t) => t.key === current?.key)
        const to = list[(at + step + list.length) % list.length]
        if (step && to) choose(to, true)
      },
    },
  }, list.map((t) => h("button", { type: "button", role: "tab", id: `tab-${t.key}`, "aria-selected": String(t === current), "aria-controls": "tab-panel", tabindex: t === current ? "0" : "-1", on: { click: () => choose(t) } }, t.label, t.count ? h("span", { class: "tabs__count" }, t.count) : null)))
  return h("div", { id: "review-tabs" }, bar, h("div", { role: "tabpanel", id: "tab-panel", "aria-labelledby": `tab-${current?.key ?? ""}` }, current ? await current.draw() : null))
}

async function undoRecording(app: App, v: CallView) {
  if (!(await confirmDialog("Was this the wrong recording?", [h("p", null, "The review and its transcript are taken off this call. If the call had an earlier review, that one comes back.")], "Undo this review"))) return
  await app.act(async () => {
    const result = await wrongRecording(app.ctx, v.call.id)
    if (result.ok) {
      app.view.delete(`result:${v.call.id}`)
      app.toast(result.value.restored ? "Undone. The earlier review is back." : "Undone. The call is waiting for its review again.")
    }
    return result
  })
}

async function deleteCall(app: App, v: CallView) {
  const plan = await planCallDeletion(app.ctx, v.call.id)
  if (!plan || !(await confirmDialog(plan.title, [h("p", null, "This removes, for good:"), h("ul", null, plan.lines.map((l) => h("li", null, `${l.count} ${l.label}`))), h("p", { class: "hint" }, BACKUP_NOTE)], "Delete"))) return
  if (await app.act(() => runDeletion(app.ctx, { kind: "call", id: v.call.id }), "Deleted.")) app.go("#/calls")
}
