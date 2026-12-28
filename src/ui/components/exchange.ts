/** §6.2. One exchange with Gemini by hand: see what will be shared, copy it, paste the answer, see what held up. */
import { NEEDS_AUDIO, PURPOSE_LINE } from "../../domain/packet/build"
import { possibleNames, hideFor } from "../../domain/packet/redact"
import { showDateTime } from "../../domain/time"
import type { ExchangeStage, Packet, ReportLine, ValidationReport } from "../../domain/types"
import type { CallView } from "../../services/calls"
import { copyText, saveFile } from "../../services/device"
import { demoAnswer, sampleFor } from "../../services/demo"
import { updateLearner } from "../../services/learners"
import { saveSettings } from "../../services/settings"
import { markCopied, preparePacket, setAside, submitAnswer, unfinished, type Submitted } from "../../services/review"
import type { App } from "../app"
import { h } from "../dom"
import { button, draft, field, plural } from "./common"
import { atTimes } from "./evidence"

export const KEEP_ACTIVITY = "Before you upload: in Gemini, turn Keep Activity off or use a temporary chat. With it on, Google says human reviewers may see chats and files, and reviewed ones can be kept for up to three years even if you delete them."
const TOKEN = /\[(?:PHONE|EMAIL|LEARNER|OTHER_LEARNER|ID|ADDRESS)\]/g

export const lastResult = (app: App, callId: string) => app.view.get(`result:${callId}`) as Submitted | undefined
const setResult = (app: App, callId: string, result: Submitted | undefined) => (result ? app.view.set(`result:${callId}`, result) : app.view.delete(`result:${callId}`))

export async function exchangePanel(app: App, v: CallView, stage: ExchangeStage): Promise<HTMLElement> {
  if (!app.writable) return h("p", { class: "none" }, "Take over in this tab to work with Gemini here.")
  const prepared = await preparePacket(app.ctx, v.call.id, stage)
  if (!prepared.ok) return h("p", { class: "error" }, prepared.message)
  const packet = prepared.value
  const audio = NEEDS_AUDIO[stage]
  const fileName = v.call.source.fileName ?? "the recording"
  const result = lastResult(app, v.call.id) ?? (v.packet?.id === packet.id ? unfinished(v) : null)

  return h("section", { class: "exchange", "aria-label": PURPOSE_LINE[stage] },
    h("h2", null, PURPOSE_LINE[stage]),
    h("ol", { class: "steps" },
      h("li", null,
        h("p", null, h("strong", null, "Copy the message"), ` (${(packet.text ?? "").length.toLocaleString("en-IN")} characters)`),
        sharing(app, v, packet, audio),
        h("div", { class: "actions" }, button(packet.copiedAt ? "Copy again" : "Copy message", () => void copy(app, v, packet), "main"), packet.copiedAt && h("span", { class: "quiet" }, `Copied ${showDateTime(packet.copiedAt)}`)),
        h("p", { class: "hint" }, "It stays on your clipboard, and in any clipboard history app, until you copy something else.")),
      h("li", null, h("p", null, h("strong", null, "Paste it into a new Gemini chat"), audio && [" and attach ", h("code", null, fileName)], "."),
        h("p", { class: "hint" }, "Check that all of it arrived. It should end with ", h("code", null, ending(packet.text ?? "")), "."),
        audio && h("details", null, h("summary", null, "If the end is missing"), h("div", { class: "stack" }, h("p", null, "Gemini's box may be too small for it. Save the message as a text file and attach that, together with the recording. It holds Relay's instructions, not the call."),
          h("div", { class: "actions" }, button("Save as a file", () => void copy(app, v, packet, true)))))),
      h("li", null, pasteBox(app, v, packet, "Paste Gemini's answer here"))),
    result && result.kind !== "accepted" && resultPanel(app, v, packet, result))
}

function sharing(app: App, v: CallView, packet: Packet, audio: boolean): HTMLElement {
  const seenKey = "preview-seen"
  const text = packet.text ?? ""
  const hidden = [...text.matchAll(TOKEN)].length
  // §6.5: the first text of each session is shown opened out, with what was hidden marked.
  const first = !audio && !app.view.has(seenKey)
  const names = audio || !v.transcript ? [] : possibleNames(v.transcript.turns, hideFor(v.learner))
  const details = h("details", { open: first, on: { toggle: () => app.view.set(seenKey, true) } }, h("summary", null, "Read exactly what will be shared"), h("pre", { class: "preview", tabindex: "0" }, highlight(text)))
  return h("div", { class: "sharing" },
    h("dl", { class: "facts" }, h("dt", null, "Goes to"), h("dd", null, "Gemini, through your own app, by hand"), h("dt", null, "Message code"), h("dd", { class: "time" }, packet.id)),
    audio
      ? h("p", { class: "note note--warn" }, h("strong", null, "The recording can't be redacted. "), `It carries the learner's voice, name and number. Deleting it here later can't recall it. ${KEEP_ACTIVITY}`)
      : h("p", { class: "quiet" }, hidden ? `${plural(hidden, "detail")} hidden, such as names and numbers.` : "No names or numbers were found to hide.", " Read it before you copy it."),
    names.length > 0 && v.learner && h("div", { class: "note note--warn" }, h("p", null, "These look like names that aren't hidden yet:"),
      h("div", { class: "actions" }, names.map((name) => button(`Hide ${name}`, () => void app.act(async () => { if (v.learner) return updateLearner(app.ctx, v.learner.id, { hidden: [...v.learner.hidden, { text: name, as: "LEARNER" }] }) }))))),
    details)
}

function highlight(text: string) {
  const parts: (string | HTMLElement)[] = []
  let from = 0
  for (const m of text.matchAll(TOKEN)) {
    parts.push(text.slice(from, m.index), h("mark", null, m[0]))
    from = m.index + m[0].length
  }
  return [...parts, text.slice(from)]
}

/** The last words of the message, so I can see at a glance that nothing was cut off. */
const ending = (text: string) => text.trimEnd().slice(-22)
const ATTACHED = "Follow the instructions in the attached text file exactly. The recording is attached too."

async function copy(app: App, v: CallView, packet: Packet, asFile = false) {
  await app.act(async () => {
    const noted = await markCopied(app.ctx, packet.id, "packet_copied")
    if (!noted.ok) {
      if (noted.code !== "busy" || !noted.detail) return noted
      await setAside(app.ctx, noted.detail)
      app.toast("The other call is set aside. It keeps its place, and its answer can still be pasted later.")
      const again = await markCopied(app.ctx, packet.id, "packet_copied")
      if (!again.ok) return again
    }
    setResult(app, v.call.id, undefined)
    if (!asFile) return copyText(packet.text ?? "")
    saveFile(`relay-message-${packet.id.slice(-6)}.txt`, new Blob([packet.text ?? ""], { type: "text/plain" }))
    return copyText(ATTACHED)
  }, asFile ? "Saved to your downloads. A one-line message is copied: paste that in Gemini and attach both files." : "Copied.")
}

function pasteBox(app: App, v: CallView, packet: Packet, label: string): HTMLElement {
  const key = `paste:${v.call.id}`
  const box = draft(h("textarea", { id: "answer", rows: 5, spellcheck: "false", value: String(app.view.get(key) ?? ""), on: { input: () => app.view.set(key, box.value) } }))
  const model = draft(h("input", { type: "text", id: "model", value: v.settings.geminiModel, maxlength: 60, autocomplete: "off" }))
  const check = () => app.act(async () => {
    if (!box.value.trim()) return { ok: false, message: "Paste Gemini's answer first." }
    const used = model.value.trim()
    if (used !== v.settings.geminiModel) await saveSettings(app.ctx, { geminiModel: used })
    const result = await submitAnswer(app.ctx, v.call.id, box.value, used || null)
    if (!result.ok) return result
    setResult(app, v.call.id, result.value)
    if (result.value.kind !== "rejected") {
      box.value = ""
      app.view.delete(key)
    }
    if (result.value.kind === "accepted") app.view.delete(`stage:${v.call.id}`)
  }).then(() => showResult(lastResult(app, v.call.id)))
  const own = app.demo ? sampleFor(v.call.source.fileName) : null
  return h("div", { class: "stack" }, h("label", { for: "answer" }, h("strong", null, label)), box, field("Gemini model (optional)", model, "As the Gemini app names it. Saved with the review, so you can compare models later."), h("div", { class: "actions" }, button("Check answer", () => void check(), "main"),
    own && button("Use the sample answer", () => { app.view.set(key, demoAnswer(packet, own)); box.value = demoAnswer(packet, own) })))
}

/** The page is long, and I'm at the bottom of it when I press Check answer. */
function showResult(result: Submitted | undefined) {
  if (result?.kind === "accepted") window.scrollTo(0, 0)
  else document.querySelector(".result")?.scrollIntoView({ block: "nearest" })
}

/** Green, amber or red, always in words (§6.2). */
export function resultPanel(app: App, v: CallView, packet: Packet | null, result: Submitted): HTMLElement {
  if (result.kind === "rejected") return h("div", { class: "result result--bad", role: "alert" }, h("h3", null, "Not accepted"), h("p", null, result.message))
  if (result.kind === "needs_more") return h("div", { class: "result result--warn", role: "status" }, h("h3", null, "The answer was cut off"), h("p", null, `${result.have}. Nothing is lost. Send this in the same Gemini chat, then paste the next part above.`), sameChat(app, packet, "Copy message", result.ask, "continuation_copied"))
  const { report } = result
  const n = report.fixes.length + report.rejections.length
  return h("div", { class: `result result--${n ? "warn" : "good"}`, role: "status" },
    h("div", { class: "heading" }, h("h3", null, n ? `Accepted with ${plural(n, "fix", "fixes")}` : "Accepted"), button("Dismiss", () => { setResult(app, v.call.id, undefined); void app.render() }, "quiet")),
    n > 0 && h("details", null, h("summary", null, "What was changed or thrown out"), reportLists(v, report)),
    repairOffer(app, v, result.stage, result.repair),
    h("p", { class: "hint" }, "Delete this chat in Gemini if you don't want it in your Gemini history."))
}

/** A message for the chat that's already open, with what it says. */
const sameChat = (app: App, packet: Packet | null, label: string, text: string, what: "repair_copied" | "continuation_copied") => h("div", { class: "stack" }, h("pre", { class: "preview preview--short", tabindex: "0" }, text),
  h("div", { class: "actions" }, button(label, () => void app.act(async () => { if (packet) await markCopied(app.ctx, packet.id, what); return copyText(text) }, "Copied. Paste it into the same Gemini chat."), "main")))

/** One more try for what was thrown out, while that message is still the current one and there are tries left (§6.2). */
export function repairOffer(app: App, v: CallView, stage: ExchangeStage, message: string | null): HTMLElement | null {
  const p = v.packet
  if (!message || !app.writable || !p?.usedAt || p.stage !== stage || p.repairsUsed >= v.settings.repairRounds) return null
  return h("div", { class: "stack" }, h("p", null, "Gemini can try again on what was thrown out. This is optional: everything else is already saved."), sameChat(app, p, "Copy repair message", message, "repair_copied"), pasteBox(app, v, p, "Paste the repaired part here"))
}

export function reportLists(v: CallView, report: Pick<ValidationReport, "fixes" | "rejections">): HTMLElement {
  const list = (title: string, lines: readonly ReportLine[]) => (lines.length ? [h("h4", null, title), h("ul", { class: "lines" }, lines.map((l) => h("li", null, atTimes(l.detail, v.transcript?.turns ?? []))))] : null)
  return h("div", null, list("Thrown out", report.rejections), list("Put right", report.fixes), !report.fixes.length && !report.rejections.length && h("p", { class: "quiet" }, "Nothing had to be changed."))
}
