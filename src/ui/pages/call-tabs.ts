/** The tabs beside the transcript. Every number and claim here can be clicked back to somebody's exact words. */
import { REASONS } from "../../domain/memory/lessons"
import { effective, isUndecided } from "../../domain/score"
import { showClock, showDateTime, showDue } from "../../domain/time"
import type { CorrectionReason, Criterion, CriterionRating, Evidence, IntegrityFlag, Lesson, MyRating, QuestionObservation, Rubric, ThirdShare } from "../../domain/types"
import { REASON_TEXT, type QueueItem } from "../../domain/validate/queue"
import { outreachBlocked } from "../../domain/validate/strategy"
import { purposeOf } from "../../domain/review"
import type { Strategy, StrategyPart } from "../../domain/strategy"
import { editTurn, matchesRecording, recordCheck, storedAudio, type CallView, type TurnEdit } from "../../services/calls"
import { approveLesson, discardLesson } from "../../services/memory"
import { decideFlag, judgeMoment, overrideRating } from "../../services/review"
import { activeRubric } from "../../services/rubrics"
import type { App } from "../app"
import { button, chip, draft, empty, field, humanise, plural, scoreText, select } from "../components/common"
import { atTimes, jumpTo, MARKS_LEGEND, quote, quotes, speakerName } from "../components/evidence"
import { exchangePanel, lastResult, repairOffer, reportLists } from "../components/exchange"
import { ClipPlayer } from "../components/player"
import { fixSaved } from "../components/transcript"
import { h } from "../dom"

// ---------------------------------------------------------------- Check (§7.5)

export async function checkTab(app: App, v: CallView, queue: readonly QueueItem[]): Promise<HTMLElement> {
  const later = (app.view.get(`later:${v.call.id}`) as Set<string> | undefined) ?? new Set<string>()
  const items = [...queue.filter((i) => !later.has(i.turnId)), ...queue.filter((i) => later.has(i.turnId))]
  const player = await playerFor(app, v)
  return h("div", { class: "stack" },
    h("p", { class: "quiet" }, "These lines would change the advice if one word was misheard. Listen to them, not the whole call."),
    audioRow(app, v, player),
    items.length ? h("ol", { class: "cards" }, items.map((item) => checkCard(app, v, item, player, later))) : empty("Nothing left to check on this call."),
    h("p", { class: "hint" }, "Fixing a line checks the review again. Nothing is sent to Gemini unless you ask."))
}

async function playerFor(app: App, v: CallView): Promise<ClipPlayer | null> {
  const key = `player:${v.call.id}`
  const kept = app.view.get(key)
  if (kept instanceof ClipPlayer) return kept
  if (!v.call.keepAudio) return null
  const blob = await storedAudio(app.ctx, v.call.id)
  if (!blob) return null
  const player = new ClipPlayer(blob, "stored")
  app.view.set(key, player)
  return player
}

function audioRow(app: App, v: CallView, player: ClipPlayer | null): HTMLElement {
  if (player) {
    const shift = (by: number) => { player.shiftMs += by; void app.render() }
    return h("div", { class: "row audio-row" }, h("span", { class: "quiet" }, player.from === "stored" ? "Playing the recording kept in your vault." : "Playing the file you attached."),
      h("span", { class: "quiet" }, "If the sound doesn't match the line:"), button("5 s earlier", () => shift(-5000), "quiet"), button("5 s later", () => shift(5000), "quiet"), player.shiftMs !== 0 && h("span", { class: "time" }, `${player.shiftMs > 0 ? "+" : "−"}${Math.abs(player.shiftMs) / 1000} s`))
  }
  if (app.demo) return h("p", { class: "note" }, "The demo has no recordings, so checks here are marked \"without audio\".")
  const input = h("input", {
    type: "file", id: "attach", accept: "audio/*,.mp3,.m4a,.wav,.aac,.ogg,.flac,.amr", on: {
      change: () => void app.act(async () => {
        const file = input.files?.[0]
        if (!file) return
        if (!(await matchesRecording(app.ctx, v.call.id, await file.arrayBuffer()))) return { ok: false, message: "That's a different file from the one you imported. Nothing was attached." }
        app.view.set(`player:${v.call.id}`, new ClipPlayer(file, "attached"))
      }),
    },
  })
  return field("Attach the recording to listen", input, `${v.call.source.fileName ?? "The file you imported"}. It stays on this computer and isn't saved. Without it, you can still confirm from memory.`)
}

function checkCard(app: App, v: CallView, item: QueueItem, player: ClipPlayer | null, later: Set<string>): HTMLElement {
  const turns = v.transcript?.turns ?? []
  const at = turns.findIndex((t) => t.id === item.turnId)
  const turn = turns[at]
  if (!turn) return h("li", null)
  const how = player ? ("audio" as const) : ("without_audio" as const)
  const end = turn.endMs ?? turns[at + 1]?.startMs ?? (turn.startMs ?? 0) + 8000
  const run = (work: () => Promise<{ ok: boolean; message?: string }>, done: string) => () => void app.act(work, done)
  const words = draft(h("textarea", { rows: 2, id: `fix-${turn.id}`, "aria-label": "Correct words", value: turn.text }))
  const fixing = app.view.get(`fixing:${v.call.id}`) === turn.id
  const fix = (change: () => TurnEdit, first?: string) => () => void app.act(async () => {
    const r = await editTurn(app.ctx, v.call.id, turn.id, change(), how)
    if (r.ok) {
      app.view.delete(`fixing:${v.call.id}`)
      app.toast(fixSaved(r.value, first))
    }
    return r
  })
  return h("li", { class: "card" },
    h("p", { class: "card__meta" }, h("button", { type: "button", class: "link time", on: { click: () => jumpTo(turn.id) } }, showClock(turn.startMs)), speakerName(turn), ...item.reasons.slice(0, 2).map((r) => chip(REASON_TEXT[r], r === "hard_flag" ? "bad" : "warn"))),
    fixing ? words : h("p", { class: "card__text", lang: "hi-Latn" }, turn.text),
    !app.writable ? null : fixing
      ? h("div", { class: "actions" }, button("Save the correct words", fix(() => ({ text: words.value })), "main"), button("Cancel", () => { app.view.delete(`fixing:${v.call.id}`); void app.render() }, "quiet"))
      : h("div", { class: "actions" },
        player && turn.startMs !== null && button("Play", () => void player.play(turn.startMs ?? 0, end).catch(() => app.toast("This recording can't be played in this browser.", "bad")), "main"),
        button("Words are right", run(() => recordCheck(app.ctx, v.call.id, turn.id, "confirmed", how), player ? "Marked as listened to." : "Marked as checked without audio.")),
        button("Fix words", () => { app.view.set(`fixing:${v.call.id}`, turn.id); void app.render().then(() => document.getElementById(`fix-${turn.id}`)?.focus()) }),
        turn.speaker !== "other" && button(turn.speaker === "counsellor" ? "The learner said this" : "I said this", fix(() => ({ speaker: turn.speaker === "counsellor" ? "learner" : "counsellor" }), "Speaker changed.")),
        turn.speaker !== "other" && button("Someone else", fix(() => ({ speaker: "other" }), "Speaker changed.")),
        button("Can't tell", run(() => recordCheck(app.ctx, v.call.id, turn.id, "unclear", how), "Marked unclear."), "quiet"),
        !later.has(turn.id) && button("Later", () => { app.view.set(`later:${v.call.id}`, new Set([...later, turn.id])); void app.render() }, "quiet")))
}

// ---------------------------------------------------------------- Scores

const SKILL = { discovery: "Discovery", value: "Value alignment", objection: "Objection handling", next_steps: "Next steps" } as const

export async function scoresTab(app: App, v: CallView): Promise<HTMLElement> {
  const review = v.review
  if (!review) return h("div", null)
  const rubric = await activeRubric(app.ctx)
  const s = review.computed
  const group = (axis: "A" | "B", title: string) => h("section", { class: "block" }, h("h3", null, title), h("ul", { class: "ratings" }, rubric.criteria.filter((c) => c.axis === axis).map((c) => ratingRow(app, v, rubric, c))))
  return h("div", { class: "stack" },
    s.notes.length > 0 && h("div", { class: "note" }, s.notes.map((n) => h("p", null, n))),
    h("div", { class: "mini" }, ([["Read", s.read.score], ["Steer", s.steer.score], ["Commit", s.commit.score], ...(Object.entries(SKILL) as [keyof typeof SKILL, string][]).map(([k, label]): [string, number | null] => [label, s.skills[k]])] as [string, number | null][]).map(([label, score]) => h("div", { class: "figure" }, h("span", { class: "figure__label" }, label), scoreText(score, label)))),
    s.penalties.length > 0 && h("section", { class: "block" }, h("h3", null, "Taken off Influence"), h("ul", { class: "ledger" }, s.penalties.map((p) => h("li", null, h("span", { class: "num" }, p.points ? `−${p.points}` : "0"), h("span", null, p.label, p.why && h("span", { class: "quiet" }, `. ${p.why}`)), p.turnIds[0] && h("button", { type: "button", class: "link time", on: { click: () => jumpTo(p.turnIds[0] ?? "") } }, showClock(v.transcript?.turns.find((t) => t.id === p.turnIds[0])?.startMs ?? null)))))),
    group("A", "Counselling"), group("B", "Influence"),
    h("p", { class: "hint" }, MARKS_LEGEND))
}

function ratingRow(app: App, v: CallView, rubric: Rubric, c: Criterion): HTMLElement {
  const r = v.review?.ratings.find((x) => x.criterionId === c.id)
  if (!r || !v.review) return h("li", null)
  const e = effective(c, r, purposeOf(v.call, v.review), rubric.landedCap)
  const key = `open:${v.call.id}`
  const open = (app.view.get(key) as Set<string> | undefined) ?? new Set<string>()
  const shown = e.status === "rated" ? `${e.rating} of 4` : e.status === "na" ? "Doesn't apply" : "Unknown"
  const changing = app.view.get(`rating:${v.call.id}`) === c.id
  return h("li", null, h("details", { open: open.has(c.id) || changing, on: { toggle: (event) => { const next = new Set(open); if ((event.target as HTMLDetailsElement).open) next.add(c.id); else next.delete(c.id); app.view.set(key, next); open.clear(); next.forEach((x) => open.add(x)) } } },
    h("summary", null, h("span", { class: "ratings__name" }, c.name), pips(e.status === "rated" ? e.rating : null), h("span", { class: "ratings__value" }, shown, r.myOverride && h("span", { class: "quiet" }, " (yours)"))),
    h("div", { class: "ratings__body stack" },
      h("p", null, atTimes(r.reason, v.transcript?.turns ?? [])),
      r.myOverride && h("p", { class: "quiet" }, `Your rating. Gemini said ${r.status === "rated" ? `${r.rating} of 4` : r.status}.${r.myOverride.note ? ` You wrote: ${r.myOverride.note}` : ""}`),
      e.capped && h("p", { class: "quiet" }, "Counted as 2: the reply doesn't show that it landed."),
      quotes(v, r.evidence, c.axis === "B" && r.responseEvidence.length ? "What you said" : undefined), quotes(v, r.responseEvidence, "What came back"),
      r.betterLine && h("p", { class: "say" }, h("span", { class: "label" }, "Better line"), h("span", { lang: "hi-Latn" }, `“${r.betterLine}”`)),
      h("details", { class: "anchors" }, h("summary", null, "What each rating means"), h("p", null, c.definition), h("ol", { start: 0 }, (["0", "1", "2", "3", "4"] as const).map((k) => h("li", null, c.anchors[k]))), h("p", { class: "hint" }, `Evidence for this criterion: ${c.evidenceGrade}`)),
      app.writable && e.status !== "na" || r.myOverride ? changing ? ratingForm(app, v, c, r) : h("div", { class: "actions" }, button("Change rating", () => { app.view.set(`rating:${v.call.id}`, c.id); void app.render() }), r.myOverride && button("Use Gemini's rating", () => void app.act(() => overrideRating(app.ctx, v.call.id, c.id, null, "other"), "Back to Gemini's rating."), "quiet")) : null,
      lessonPrompt(app, v, c.id))))
}

/** Nothing at all for "unknown", so it can't be mistaken for a 0. */
const pips = (n: number | null) => n !== null && h("span", { class: "pips", "aria-hidden": "true" }, [1, 2, 3, 4].map((i) => h("span", { class: i <= n ? "pip pip--on" : "pip" })))

function ratingForm(app: App, v: CallView, c: Criterion, r: CriterionRating): HTMLElement {
  const start = r.myOverride ?? { status: r.status, rating: r.rating }
  let value = start.status === "rated" ? String(start.rating) : start.status
  let reason: CorrectionReason = "too_harsh"
  const note = draft(h("input", { type: "text", id: "rating-note", maxlength: 200 }))
  const close = () => app.view.delete(`rating:${v.call.id}`)
  const save = () => app.act(async () => {
    const mine: MyRating = value === "na" || value === "unknown" ? { status: value, rating: null, note: note.value.trim() } : { status: "rated", rating: Number(value) as MyRating["rating"], note: note.value.trim() }
    const result = await overrideRating(app.ctx, v.call.id, c.id, mine, reason)
    if (result.ok) {
      close()
      offerLesson(app, v, c.id, result.value.lesson)
    }
    return result
  }, "Saved. Scores use your rating.")
  return h("div", { class: "form" },
    field("Your rating", draft(select("rating-value", [["0", "0"], ["1", "1"], ["2", "2"], ["3", "3"], ["4", "4"], ["na", "Doesn't apply"], ["unknown", "Unknown"]], value, (x) => { value = x }))),
    field("Why", draft(select<CorrectionReason>("rating-reason", REASONS.rating.map((x) => [x.code, x.label] as const), reason, (x) => { reason = x }))),
    field("In a few words", note, "Relay can turn this into a rule for future reviews. You approve the wording first."),
    h("div", { class: "actions" }, button("Save", () => void save(), "main"), button("Cancel", () => { close(); void app.render() }, "quiet")))
}

/** `at` is what I just changed, so the question appears right there and not somewhere I'd have to scroll to. */
const offerLesson = (app: App, v: CallView, at: string, lesson: Lesson | null) => { if (lesson) app.view.set(`lesson:${v.call.id}`, { at, lesson }) }

/** §11.2: a drafted lesson, for one-click approval or editing. Until then it goes nowhere. */
function lessonPrompt(app: App, v: CallView, at: string): HTMLElement | null {
  const offer = app.view.get(`lesson:${v.call.id}`) as { at: string; lesson: Lesson } | undefined
  if (offer?.at !== at) return null
  const { lesson } = offer
  const text = draft(h("textarea", { id: "lesson-text", rows: 2, value: lesson.text, "aria-label": "Rule for future reviews" }))
  const close = () => app.view.delete(`lesson:${v.call.id}`)
  return h("div", { class: "note" }, h("p", null, h("strong", null, "Use this as a rule in future reviews?"), " Gemini will read it with every call it fits."), text,
    h("div", { class: "actions" }, button("Use this rule", () => void app.act(async () => { await approveLesson(app.ctx, lesson.id, text.value); close() }, "Added. You can switch it off in Settings."), "main"), button("No, discard it", () => void app.act(async () => { await discardLesson(app.ctx, lesson.id); close() }), "quiet")))
}

// ---------------------------------------------------------------- Learner

export function learnerTab(app: App, v: CallView): HTMLElement {
  const r = v.review
  if (!r) return h("div", null)
  const s = r.learnerSnapshot
  const line = (label: string, text: string | null | undefined, evidence: readonly Evidence[] = [], note?: string) => (text ? h("div", { class: "fact" }, h("h3", null, label), h("p", null, text, note && h("span", { class: "quiet" }, ` ${note}`)), quotes(v, evidence)) : null)
  const { by, thirds } = r.metrics.changeTalk
  const share = (t: ThirdShare) => (t.share === null ? "Too little to say" : `${Math.round(t.share * 100)}%`)
  return h("div", { class: "stack" },
    h("p", { class: "quiet" }, "Guesses from this call, each with their words behind it. Never a label or a diagnosis."),
    line("Goal", r.learnerGoal?.statement, r.learnerGoal?.evidence),
    line("Possible motive", s.primaryMotive?.statement, s.primaryMotive?.evidence, s.primaryMotive ? `(${s.primaryMotive.confidence} confidence)` : ""),
    line("Possible fear", s.hiddenFear?.statement, s.hiddenFear?.evidence, s.hiddenFear ? `(${s.hiddenFear.confidence} confidence)` : ""),
    s.decisionMakers.map((d) => line("Also decides", d.who, d.evidence)), s.constraints.map((c) => line("Constraint", c.statement, c.evidence)),
    line("Where they are", s.awarenessStage === "unknown" ? null : humanise(s.awarenessStage)), line("How they talk", s.style),
    s.buyingSignals.length > 0 && h("div", { class: "fact" }, h("h3", null, "Signs of interest"), quotes(v, s.buyingSignals)), s.redFlags.length > 0 && h("div", { class: "fact" }, h("h3", null, "Signs of doubt about you"), quotes(v, s.redFlags)),
    h("div", { class: "fact" }, h("h3", null, "Reasons for, against reasons to wait"),
      h("table", { class: "plain" }, h("thead", null, h("tr", null, h("th", { scope: "col" }, `Part of the call${by === "time" ? "" : " (by turn)"}`), h("th", { scope: "col", class: "num" }, "Share for"), h("th", { scope: "col", class: "num" }, "For"), h("th", { scope: "col", class: "num" }, "Wait"), h("th", { scope: "col", class: "num" }, "Left out"))),
        h("tbody", null, thirds.map((t, i) => h("tr", null, h("th", { scope: "row" }, ["First third", "Middle", "Last third"][i]), h("td", { class: "num" }, share(t)), h("td", { class: "num" }, t.change), h("td", { class: "num" }, t.sustain), h("td", { class: "num" }, t.excluded))))),
      h("p", { class: "hint" }, r.metrics.endCommitment ? `Strongest commitment near the end: ${r.metrics.endCommitment} of 3.` : "No commitment in the last fifth of the call.")),
    r.moments.length > 0 && h("div", { class: "fact" }, h("h3", null, "Moments"), h("ul", { class: "cards" }, r.moments.map((m) => h("li", { class: "card" },
      h("p", { class: "card__meta" }, h("strong", null, humanise(m.technique)), chip(humanise(m.responseLabel)), m.landed !== null && chip(m.landed ? "Landed" : "Didn't land", m.landed ? "good" : "plain"), m.myVerdict && chip(m.myVerdict === "agree" ? "You agree" : "You disagree")),
      quotes(v, m.before, "Before"), quotes(v, m.move, "Your move"), quotes(v, m.response, "What came back"), m.alternativeReading && h("p", { class: "quiet" }, `Another reading: ${m.alternativeReading}`),
      !app.writable ? null : app.view.get(`moment:${v.call.id}`) === m.id ? reasonForm(app, v, "moment", m.id, REASONS.moment, (reason, note) => judgeMoment(app.ctx, v.call.id, m.id, "disagree", reason, note), "Saved. Your view is kept beside Gemini's.")
        : h("div", { class: "actions" }, m.myVerdict ? button("Undo", () => void app.act(() => judgeMoment(app.ctx, v.call.id, m.id, null)), "quiet") : [button("Agree", () => void app.act(() => judgeMoment(app.ctx, v.call.id, m.id, "agree")), "quiet"), button("Disagree", () => { app.view.set(`moment:${v.call.id}`, m.id); void app.render() }, "quiet")]), lessonPrompt(app, v, m.id))))),
    r.decisiveMoments.length > 0 && h("div", { class: "fact" }, h("h3", null, "Where the call turned"), r.decisiveMoments.map((d) => h("div", null, h("p", null, d.direction === "up" ? "↑ Up. " : "↓ Down. ", d.summary), quotes(v, d.evidence)))))
}

// ---------------------------------------------------------------- Strategist

export async function strategistTab(app: App, v: CallView): Promise<HTMLElement> {
  const stage = app.view.get(`stage:${v.call.id}`)
  const s = v.strategy
  if (stage === "strategy") return h("div", null, s && button("Back to the plan", () => { app.view.delete(`stage:${v.call.id}`); void app.render() }, "quiet"), await exchangePanel(app, v, "strategy"))
  const ask = (label: string) => app.writable && h("div", { class: "actions" }, button(label, () => { app.view.set(`stage:${v.call.id}`, "strategy"); void app.render() }, s ? "plain" : "main"))
  if (!s) return h("div", { class: "stack" }, h("p", null, "A separate read of this learner and a plan for the next call. It costs one more Gemini reply, in a fresh chat, and sends text only."), h("p", { class: "quiet" }, "The review is complete without it."), ask("Add strategy"))
  if (s.withdrawn) {
    const why = s.withdrawn === "speaker" ? "You changed who said a line this strategy quotes, so its advice may be wrong. Changing it back brings the strategy back." : "You rewrote most of a line this strategy quotes, so its advice may be wrong. Undoing that brings the strategy back."
    return h("div", { class: "stack" }, h("p", { class: "note note--warn" }, h("strong", null, "Withdrawn. "), why), ask("Ask for a new strategy"))
  }
  return h("div", { class: "stack" }, fixNote(v, s), planView(app, v, s), ask(s.setAside.length ? "Ask for a new strategy" : "Ask again"))
}

const PART: Record<StrategyPart, string> = {
  guess: "Guess", opener: "Open with", firstQuestion: "Ask first", objectionPlan: "When they push back", anchor: "Before any price", close: "To close", avoid: "Avoid", realDecision: "Really deciding", whoDecides: "Who decides",
  likelyNextObjection: "Likely next objection", caresMost: "They care most about", whatMakesYesEasy: "What makes yes easy", alternativeExplanation: "It may not be about you", better: "Better line",
}

/** What I corrected after the strategy was written, and what went with it. */
function fixNote(v: CallView, s: Strategy): HTMLElement | null {
  if (!s.fixes.length) return null
  const guesses = s.setAside.filter((x) => x.part === "guess").length
  const lines = s.setAside.length - guesses
  const said = (words: string) => h("q", { lang: "hi-Latn" }, words)
  return h("div", { class: s.setAside.length ? "note note--warn" : "note" },
    h("p", null, h("strong", null, `You fixed ${s.fixes.length === 1 ? "a line" : `${s.fixes.length} lines`} after this strategy was written. `), s.setAside.length ? "It still stands, except for what rested on the old words." : "It still stands, and its quotes use your words."),
    h("ul", { class: "lines" }, s.fixes.flatMap((f) => f.parts.map((p) => h("li", null, timeLink(v, f.turnId), " ", p.was && p.now ? [said(p.was), " is now ", said(p.now)] : p.now ? [said(p.now), " was added"] : [said(p.was), " was removed"])))),
    s.setAside.length > 0 && h("details", null, h("summary", null, `Set aside: ${[guesses && plural(guesses, "guess", "guesses"), lines && plural(lines, "line")].filter(Boolean).join(", ")}`),
      h("ul", { class: "lines" }, s.setAside.map((x) => h("li", null, h("span", { class: "quiet" }, `${PART[x.part]}: `), h("span", { lang: "hi-Latn" }, x.text))))),
    s.setAside.length > 0 && h("p", { class: "quiet" }, "None of that goes into your brief. Undoing the fix brings it back."))
}

const timeLink = (v: CallView, turnId: string) => h("button", { type: "button", class: "link time", on: { click: () => jumpTo(turnId) } }, showClock(v.transcript?.turns.find((t) => t.id === turnId)?.startMs ?? null))

function planView(app: App, v: CallView, s: Strategy): HTMLElement {
  // The learner's state today decides, not the one on the day the plan was made (§8.1, F15).
  const blocked = v.learner !== null && outreachBlocked(v.learner.contactState, app.ctx.nowMs())
  const n = blocked ? { opener: null, firstQuestion: null, objectionPlan: null, anchor: null, close: null, avoid: [] } : s.nextCall
  const line = (part: "opener" | "firstQuestion" | "objectionPlan" | "anchor" | "close") => (n[part] ? h("div", { class: "fact" }, h("h3", null, PART[part]), h("p", { class: "say", lang: "hi-Latn" }, `“${n[part]}”`)) : null)
  const fact = (part: StrategyPart, text: string | null) => (text ? h("p", null, h("strong", null, `${PART[part]}: `), text) : null)
  const quiet = [n.opener, n.firstQuestion, n.objectionPlan, n.anchor, n.close].every((x) => x === null)
  const { read, leverage, stall } = s
  return h("div", { class: "stack" },
    !quiet && !s.honestLever && h("p", { class: "note note--warn" }, h("strong", null, "No honest lever. "), "Nothing true would move this learner now."),
    !quiet && s.recommendation && h("p", null, chip(humanise(s.recommendation), s.recommendation === "push_forward" ? "good" : "plain")),
    blocked && h("p", { class: "note" }, "There are no lines to say: this learner's contact state blocks outreach. What follows is for you only."),
    !blocked && quiet && !s.setAside.length && h("p", { class: "note" }, "This strategy has no lines to say. If it was written while the learner's contact state blocked outreach, ask again."),
    (!quiet || n.avoid.length > 0) && h("section", { class: "block" }, h("h2", null, "Next call"), line("opener"), line("firstQuestion"), line("objectionPlan"), line("anchor"), line("close"), n.avoid.length > 0 && h("div", { class: "fact" }, h("h3", null, PART.avoid), h("ul", null, n.avoid.map((a) => h("li", null, a))))),
    (read.hypotheses.length > 0 || read.realDecision || read.whoDecides || read.likelyNextObjection) && h("section", { class: "block" }, h("h2", null, "The read"), fact("realDecision", read.realDecision), fact("whoDecides", read.whoDecides), fact("likelyNextObjection", read.likelyNextObjection),
      read.hypotheses.map((x) => h("div", { class: "card" }, h("p", { class: "card__meta" }, h("strong", null, humanise(x.kind)), chip(`${Math.round(x.confidence * 100)}% sure`)), h("p", null, x.statement), quotes(v, x.evidence, "For"), quotes(v, x.contrary, "Against"), x.alternative && h("p", { class: "quiet" }, `Another reading: ${x.alternative}`), !blocked && x.tellApart && h("p", { class: "say" }, h("span", { class: "label" }, "To find out, ask"), h("span", { lang: "hi-Latn" }, `“${x.tellApart}”`))))),
    (leverage.caresMost || leverage.whatMakesYesEasy || leverage.costOfWaitingInTheirWords.length > 0) && h("section", { class: "block" }, h("h2", null, "What moves them"), fact("caresMost", leverage.caresMost), fact("whatMakesYesEasy", leverage.whatMakesYesEasy), quotes(v, leverage.costOfWaitingInTheirWords, "What waiting costs, in their words")),
    h("section", { class: "block" }, h("h2", null, "Where it stalled"), h("p", null, stall.noMiss ? "No counselling miss found." : stall.owed.length ? `You owe: ${stall.owed.join(", ")}.` : "Nothing owed."), stall.firstUnanswered && h("div", null, h("p", { class: "label" }, "First unanswered question"), quote(v, stall.firstUnanswered)), stall.alternativeExplanation && h("p", { class: "quiet" }, `${PART.alternativeExplanation}: ${stall.alternativeExplanation}`),
      s.frameMoments.map((f) => h("p", null, timeLink(v, f.turnId), ` ${f.held ? "Held the call." : "Lost the call."} ${f.summary}`))),
    s.sayDifferently.length > 0 && h("section", { class: "block" }, h("h2", null, "Say it differently"), s.sayDifferently.map((x) => h("div", { class: "card" }, quote(v, { turnId: x.turnId, quote: x.mine, role: "counsellor" }), h("p", { class: "say", lang: "hi-Latn" }, `“${x.better}”`), h("p", { class: "quiet" }, x.why)))),
    !s.fixes.length && v.plan && v.plan.transcriptRevision !== v.transcript?.revision && h("p", { class: "hint" }, `Built on transcript revision ${v.plan.transcriptRevision}. The lines it quotes haven't changed since.`))
}

// ---------------------------------------------------------------- Questions, promises

const QUESTION_TONE = { answered: "good", partly_answered: "warn", open: "open", deferred: "warn", withdrawn: "plain", unknown: "warn" } as const

/** What I said and what they asked again, in the order it happened. */
function inOrder(v: CallView, q: QuestionObservation): (HTMLElement | null)[] {
  const at = (list: readonly Evidence[]) => v.transcript?.turns.findIndex((t) => t.id === list[0]?.turnId) ?? -1
  const said = quotes(v, q.answerEvidence, q.status === "answered" ? "Your answer" : "What you said back")
  const again = quotes(v, q.repeats, "Asked again")
  return at(q.answerEvidence) < at(q.repeats) ? [said, again] : [again, said]
}

export const questionsTab = (v: CallView) => {
  const list = v.review?.questions ?? []
  return h("div", { class: "stack" }, list.length ? h("ul", { class: "cards" }, list.map((q) => h("li", { class: "card" },
    h("p", { class: "card__meta" }, h("strong", null, humanise(q.topic)), chip(humanise(q.status), QUESTION_TONE[q.status]), q.repeats.length > 0 && chip(`Asked ${q.repeats.length + 1} times`, "open")),
    quote(v, q.question), ...inOrder(v, q), !q.answerEvidence.length && h("p", { class: "quiet" }, "No line of yours was found that answers it.")))) : empty("No questions were found in this call."),
  v.learner && list.length > 0 && h("p", { class: "hint" }, "Answered one since? Mark it on the ", h("a", { href: `#/learner/${v.learner.id}` }, `${v.learner.alias} page`), "."))
}

export const promisesTab = (app: App, v: CallView) => {
  const list = v.review?.promises ?? []
  const now = app.ctx.nowMs()
  return h("div", { class: "stack" }, list.length ? h("ul", { class: "cards" }, list.map((p) => h("li", { class: "card" },
    h("p", { class: "card__meta" }, h("strong", null, p.owner === "counsellor" ? "You" : p.owner === "learner" ? "Learner" : "Someone else"), chip(p.agreement === "unclear" ? "They asked; not clearly agreed" : humanise(p.agreement), p.agreement === "agreed" ? "good" : "plain")),
    h("p", null, p.action), h("p", { class: "quiet" }, p.dueAt ? `Due ${showDue(p.dueAt)}${Date.parse(p.dueAt) < now ? ", which has passed" : ""} ("${p.dueWords}")` : p.dueWords ? `"${p.dueWords}": no exact time` : "No time was given"), quotes(v, p.evidence)))) : empty("Nobody promised anything in this call."),
  v.learner && list.length > 0 && h("p", { class: "hint" }, "Mark promises as done on the ", h("a", { href: `#/learner/${v.learner.id}` }, `${v.learner.alias} page`), "."))
}

// ---------------------------------------------------------------- Flags (§9.4)

const STATE: Record<IntegrityFlag["state"], [string, "plain" | "good" | "warn" | "bad"]> = {
  candidate: ["Not decided", "warn"], needs_audio_check: ["Listen, then decide", "warn"], needs_source: ["Needs your decision", "warn"], confirmed: ["Confirmed", "bad"], disputed: ["You disagree", "plain"], dismissed: ["Set aside", "plain"], superseded: ["No longer applies", "plain"],
}
const SEVERITY = { hard: ["Hard flag", "bad"], penalty: ["Penalty", "warn"], review: ["Worth a look", "plain"] } as const

export async function flagsTab(app: App, v: CallView): Promise<HTMLElement> {
  const list = v.review?.flags ?? []
  const rubric = await activeRubric(app.ctx)
  return h("div", { class: "stack" },
    list.length ? h("ul", { class: "cards" }, list.map((f) => flagCard(app, v, f, rubric))) : empty("No flags on this call."),
    h("p", { class: "hint" }, "A flag is a possible breach, not a verdict. Relay can't know whether a deadline or a fee was real. Only you can."))
}

function flagCard(app: App, v: CallView, f: IntegrityFlag, rubric: Rubric): HTMLElement {
  const { label, penaltyPoints } = rubric.integrity.flags[f.code]
  const [state, tone] = STATE[f.state]
  const [severity, severityTone] = SEVERITY[f.severity]
  const disagreeing = app.view.get(`flag:${v.call.id}`) === f.id
  const decide = (d: Parameters<typeof decideFlag>[3], done: string) => () => void app.act(() => decideFlag(app.ctx, v.call.id, f.id, d), done)
  const effect = f.severity === "hard" ? "Confirming it caps the Call score at 60." : f.severity === "penalty" ? `Confirming it takes up to ${penaltyPoints} points off Influence.` : "It never changes a score."
  return h("li", { class: "card" },
    h("p", { class: "card__meta" }, h("strong", null, label), chip(severity, severityTone), chip(state, tone)),
    h("p", null, f.explanation), quotes(v, f.evidence),
    h("p", { class: "quiet" }, f.origin === "both" ? "Found by Gemini and by Relay's own check." : f.origin === "detector" ? "Found by Relay's own check. Gemini didn't flag it." : "Flagged by Gemini.", " ", isUndecided(f) && effect),
    h("details", null, h("summary", null, "History"), h("ul", { class: "lines" }, f.history.map((x) => h("li", null, h("span", { class: "time" }, showDateTime(x.at)), ` ${x.reason}`)))),
    !app.writable || f.state === "superseded" ? null : disagreeing ? reasonForm(app, v, "flag", f.id, REASONS.flag.filter((r) => r.code !== "flag_wrong_deadline_was_real" || f.code === "false_urgency"), (reason, note) => decideFlag(app.ctx, v.call.id, f.id, "disputed", reason, note), "Saved. The flag stays on record with your reason.")
      : isUndecided(f)
        ? h("div", { class: "actions" }, f.state === "needs_audio_check" && button("Listen first", () => { app.view.set(`tab:${v.call.id}`, "check"); void app.render() }), button("It was a breach", decide("confirmed", "Confirmed.")), button("Disagree", () => { app.view.set(`flag:${v.call.id}`, f.id); void app.render() }), button("Set aside", decide("dismissed", "Set aside."), "quiet"))
        : h("div", { class: "actions" }, button("Reopen", decide("reopen", "Reopened."), "quiet")),
    lessonPrompt(app, v, f.id))
}

/** §13.2: disagreeing always asks why, and the reason can become a rule. */
function reasonForm(app: App, v: CallView, kind: "flag" | "moment", id: string, reasons: readonly { code: CorrectionReason; label: string }[], save: (reason: CorrectionReason, note: string) => ReturnType<typeof decideFlag>, done: string): HTMLElement {
  let reason: CorrectionReason = reasons[0]?.code ?? "other"
  const note = draft(h("input", { type: "text", id: `${kind}-note`, maxlength: 200 }))
  const close = () => app.view.delete(`${kind}:${v.call.id}`)
  return h("div", { class: "form" }, field("Why", draft(select<CorrectionReason>(`${kind}-reason`, reasons.map((r) => [r.code, r.label] as const), reason, (x) => { reason = x }))), field("In a few words", note),
    h("div", { class: "actions" }, button("Save", () => void app.act(async () => {
      const result = await save(reason, note.value)
      if (result.ok) {
        close()
        offerLesson(app, v, id, result.value.lesson)
      }
      return result
    }, done), "main"), button("Cancel", () => { close(); void app.render() }, "quiet")))
}

// ---------------------------------------------------------------- Raw

export function rawTab(app: App, v: CallView): HTMLElement {
  const r = v.review
  if (!r) return h("div", null)
  const m = r.metrics
  const pct = (x: number | null) => (x === null ? "Unavailable" : `${Math.round(x * 100)}%`)
  const sec = (x: number | null) => (x === null ? "Unavailable" : `${Math.round(x)} s`)
  const facts = (list: [string, string | number][]) => h("dl", { class: "facts" }, list.flatMap(([k, x]) => [h("dt", null, k), h("dd", null, x)]))
  const counts = new Map<string, number>()
  for (const c of r.detectorCandidates) counts.set(c.detector, (counts.get(c.detector) ?? 0) + 1)
  return h("div", { class: "stack" },
    h("section", { class: "block" }, h("h2", null, "What Relay changed or threw out"), reportLists(v, r.validation),
      // Right after an answer the same offer is at the top of the page.
      !lastResult(app, v.call.id) && repairOffer(app, v, v.packet?.stage ?? "review", v.packet?.stage === "strategy" ? v.plan?.validation.repairMessage ?? null : r.validation.repairMessage)),
    r.limitations.length > 0 && h("section", { class: "block" }, h("h2", null, "Limits of this review"), h("ul", { class: "lines" }, r.limitations.map((l) => h("li", null, atTimes(l, v.transcript?.turns ?? []))))),
    h("section", { class: "block" }, h("h2", null, "Measurements"), h("p", { class: "quiet" }, m.timedUnavailable ?? "Approximate: Gemini's times are whole seconds."), facts([
      ["You talked", pct(m.talkShare)], ["Your longest stretch", sec(m.longestCounsellorSec)], ["Their longest stretch", sec(m.longestLearnerSec)], ["Questions you asked", m.counsellorQuestions], ["Open questions", pct(m.openQuestionShare)], ["Reflections per question", m.reflectionToQuestion === null ? "Unavailable" : m.reflectionToQuestion.toFixed(1)],
      ["Typical pause before you spoke", sec(m.medianGapSec)], ["Replies under 0.3 s", m.quickReplies ?? "Can't be measured from whole seconds"], ["Times you spoke over them", m.interruptions ?? "Unavailable"], ["Pitches before a need", m.prematurePitches], ["Open questions before the fee", m.openQuestionsBeforeFee ?? "No fee given"],
      ["Minutes to the first fee", m.minutesToFirstFee === null ? "Unavailable" : m.minutesToFirstFee.toFixed(1)], ["Times you used their name", m.nameUses ?? "No name saved"],
    ])),
    h("section", { class: "block" }, h("h2", null, "Relay's own checks"), h("p", { class: "quiet" }, "Phrases found without Gemini. Hints, not findings."), h("ul", { class: "tags" }, [...counts].sort((a, b) => b[1] - a[1]).map(([name, n]) => h("li", null, `${humanise(name)} ${n}`)))),
    h("section", { class: "block" }, h("h2", null, "Versions"), facts([
      ["Rubric", r.versions.rubric], ["Review prompt", r.versions.reviewerPrompt], ["Strategy prompt", r.versions.strategistPrompt ?? "Not used"], ["Answer format", r.versions.schema], ["Checks", r.versions.detectors], ["Route", "Gemini app, by hand"], ["Gemini model", r.model ?? "Not recorded"], ["Message code", r.packetId], ["Message fingerprint", v.packet?.textHash.slice(0, 16) ?? "–"],
      ["Transcript", `Revision ${r.transcriptRevision}`], ["Accepted", showDateTime(r.createdAt)],
    ])))
}
