/** One recording in. Everything found in the file is shown first, and nothing is saved until I say so. */
import { readFileName } from "../../domain/filename"
import { showDuration, toIstIso, fromIst } from "../../domain/time"
import type { Learner } from "../../domain/types"
import { importRecording, type NewRecording } from "../../services/calls"
import { readRecording } from "../../services/device"
import { learnerRows, learnersByPhone } from "../../services/learners"
import type { App } from "../app"
import { button, checkbox, field, learnerName, plural, select } from "../components/common"
import { h } from "../dom"

type Draft = {
  recording: NewRecording; startedAt: string | null; phone: string | null; keepAudio: boolean
  /** Learners who already have the number in the file name. */
  matches: Learner[]
  /** A learner's ID, "new", or "" while I still have to choose. */
  who: string
}

export async function importPage(app: App): Promise<HTMLElement> {
  const draft = app.view.get("draft") as Draft | undefined
  return h("div", { class: "narrow" }, h("h1", null, "Import a call"), !app.writable ? h("p", { class: "none" }, "Take over in this tab to import here.") : app.demo ? h("p", { class: "none" }, "The demo can't take real recordings. Leave it and unlock your own vault first.") : draft ? await details(app, draft) : drop(app))
}

function drop(app: App): HTMLElement {
  const status = h("p", { class: "quiet", role: "status" })
  const take = async (file: File | undefined) => {
    if (!file) return
    status.textContent = "Reading the file…"
    const read = await readRecording(file)
    if (!read.ok) {
      status.textContent = ""
      app.toast(read.message, "bad")
      return
    }
    const found = readFileName(file.name)
    const matches = found.phone ? await learnersByPhone(app.ctx, found.phone) : []
    app.view.set("draft", { recording: read.value, ...found, keepAudio: false, matches, who: matches.length > 1 ? "" : matches[0]?.id ?? "new" } satisfies Draft)
    await app.render()
  }
  const input = h("input", { type: "file", id: "recording", accept: "audio/*,.mp3,.m4a,.wav,.aac,.ogg,.flac,.amr", on: { change: () => void take(input.files?.[0]) } })
  const zone = h("div", {
    class: "drop",
    on: {
      dragover: (e) => { e.preventDefault(); zone.classList.add("drop--over") },
      dragleave: () => zone.classList.remove("drop--over"),
      drop: (e) => { e.preventDefault(); zone.classList.remove("drop--over"); void take(e.dataTransfer?.files[0]) },
    },
  }, h("p", null, h("label", { for: "recording" }, "Choose a recording"), " or drop one here."), input)
  return h("div", { class: "stack" }, zone, status, h("p", { class: "hint" }, "The file is read here, on this computer. Importing sends nothing anywhere. Keep recordings out of folders that sync to iCloud, such as Desktop or Documents."))
}

const toLocal = (iso: string | null) => iso?.slice(0, 16) ?? ""
function fromLocal(text: string): string | null {
  const m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)/.exec(text)
  return m ? toIstIso(fromIst(Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]))) : null
}

async function details(app: App, draft: Draft): Promise<HTMLElement> {
  const { recording, matches } = draft
  const others = (await learnerRows(app.ctx)).map((r) => r.learner).filter((l) => !matches.some((m) => m.id === l.id))
  const who = select("learner", [...(matches.length > 1 ? [["", "Choose who this is"] as const] : []), ...matches.map((l) => [l.id, `${learnerName(l)} · same number`] as const), ["new", "Somebody new"], ...others.map((l) => [l.id, learnerName(l)] as const)], draft.who, (id) => { draft.who = id })
  const about = matches.length > 1 ? `${plural(matches.length, "learner")} have the number in the file name.` : matches.length ? "Matched by the number in the file name." : draft.phone ? `Nobody has the number in the file name, which ends in ${draft.phone.slice(-4)}.` : "There's no number in the file name, so check if you've spoken before."
  const when = h("input", { type: "datetime-local", id: "when", value: toLocal(draft.startedAt), on: { change: () => { draft.startedAt = fromLocal(when.value) } } })
  const save = async () => {
    let to = ""
    let duplicate = false
    await app.act(async () => {
      if (!draft.who) return { ok: false, message: "Choose which learner this is first." }
      const result = await importRecording(app.ctx, recording, { startedAt: draft.startedAt, keepAudio: draft.keepAudio, ...(draft.who === "new" ? { addLearner: true } : { learnerId: draft.who }) })
      if (!result.ok && result.code !== "duplicate") return result
      duplicate = !result.ok
      to = `#/call/${result.ok ? result.value.callId : result.detail}`
      app.view.delete("draft")
    })
    if (!to) return
    app.go(to)
    if (duplicate) app.toast("This recording was already in Relay, so nothing was imported. Here it is.")
  }
  return h("div", { class: "stack" },
    h("dl", { class: "facts" },
      h("dt", null, "File"), h("dd", null, recording.fileName),
      h("dt", null, "Length"), h("dd", null, showDuration(recording.durationSec)),
      h("dt", null, "Size"), h("dd", null, `${(recording.bytes.byteLength / 1024 / 1024).toFixed(1)} MB`)),
    field("Learner", who, about),
    field("When the call started (India time)", when, draft.startedAt ? "Read from the file name. Fix it if it's wrong: \"kal\" and \"aaj\" are worked out from it." : "Not in the file name. Without it, promises like \"kal shaam tak\" can't get a due time."),
    checkbox("keep-audio", "Keep the recording in the vault", draft.keepAudio, (on) => { draft.keepAudio = on }),
    h("p", { class: "hint" }, "Off: Relay keeps the transcript, and you attach the file again when you want to listen. On: the recording is stored too, encrypted, and takes up space."),
    h("div", { class: "actions" }, button("Import", () => void save(), "main"), button("Choose another file", () => { app.view.delete("draft"); void app.render() }, "quiet")))
}
