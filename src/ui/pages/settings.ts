/** Settings: passphrase, backup, weights, lessons, and where this vault lives. */
import { criteriaFor } from "../../domain/rubric"
import { showDateTime } from "../../domain/time"
import type { Rubric } from "../../domain/types"
import { exportBackup, inspectBackup, restoreBackup, type RestoreMode } from "../../services/backup"
import { saveFile } from "../../services/device"
import { approveLesson, discardLesson, listLessons, switchLesson } from "../../services/memory"
import { VERSIONS } from "../../services/review"
import { activeRubric, changeWeights, previewWeights, rubricVersions, SHIPPED, useRubric } from "../../services/rubrics"
import { CONSENTS, loadSettings, missingConsents, passphraseHint, saveSettings, tick } from "../../services/settings"
import { storageInfo } from "../../services/start"
import { BUILD } from "../../services/vault"
import type { App } from "../app"
import { button, checkbox, chip, confirmDialog, draft, empty, field, plural, section, select } from "../components/common"
import { h } from "../dom"
import { THREAT } from "./lock"

export async function settingsPage(app: App): Promise<HTMLElement> {
  const settings = await loadSettings(app.ctx)
  const save = (change: Parameters<typeof saveSettings>[1], done = "Saved.") => void app.act(async () => { await saveSettings(app.ctx, change) }, done)
  const missing = missingConsents(settings)
  if (app.demo) return h("div", { class: "narrow" }, h("h1", null, "Settings"), h("p", null, "The demo resets every time you open it, so only the weights and lessons can be tried here."), await weights(app), await lessons(app), about(app))
  return h("div", { class: "narrow" }, h("h1", null, "Settings"),
    await backup(app, settings.lastBackupAt),
    section("Passphrase and lock", passphrase(app), field("Lock after no activity for", select("auto-lock", [["5", "5 minutes"], ["15", "15 minutes"], ["30", "30 minutes"], ["60", "1 hour"]], String(settings.autoLockMinutes), (m) => { app.vault.setAutoLock(Number(m)); save({ autoLockMinutes: Number(m) }) })), h("p", { class: "hint" }, THREAT)),
    section("Reviews",
      field("How a new call starts", select("mode", [["review", "Review: one reply"], ["transcribe_first", "Transcribe first: two replies"]], settings.defaultMode, (defaultMode) => save({ defaultMode }))),
      field("Repair tries per message", select("repairs", [["1", "One"], ["2", "Two"]], String(settings.repairRounds), (r) => save({ repairRounds: r === "2" ? 2 : 1 }))),
      field("Memory in a strategy message", select("budget", [["0", "None"], ["1500", "Up to 1,500 words"], ["3000", "Up to 3,000 words"], ["5000", "Up to 5,000 words"]], String(settings.memoryBudgetWords), (w) => save({ memoryBudgetWords: Number(w) })), "Past exchanges, with other learners' names and numbers hidden. Reviews never get this."),
      checkbox("trust", "Skip the speaker check when Gemini is sure of 9 lines in 10", settings.trustConfidentSpeakers, (trustConfidentSpeakers) => save({ trustConfidentSpeakers })),
      checkbox("call-score", "Show one Call score beside the two axes", settings.showCallScore, (showCallScore) => save({ showCallScore }))),
    section("Permissions you confirmed", missing.length > 0 && h("p", { class: "note note--warn" }, "Importing is off until you confirm these."),
      h("ul", { class: "lines" }, CONSENTS.map((c) => { const t = settings.consent.find((x) => x.key === c.key && x.text === c.text); return h("li", null, c.text, " ", h("span", { class: "quiet" }, t ? `You confirmed this on ${showDateTime(t.at)}.` : "Not confirmed.")) })),
      h("div", { class: "actions" }, missing.length ? button("I confirm both", () => save({ consent: tick(app.ctx.now()) }, "Confirmed."), "main") : button("Withdraw", () => save({ consent: [] }, "Withdrawn. Importing is off."), "quiet"))),
    await weights(app), await lessons(app), await home(app, settings.browserProfile, settings.origin),
    section("Delete everything", h("p", null, "Removes this vault from this browser profile. Without a backup, it can't be undone."), h("div", { class: "actions" }, button("Delete the whole vault", () => void wipe(app), "danger"))),
    about(app))
}

// ---------------------------------------------------------------- Backup

async function backup(app: App, last: string | null): Promise<HTMLElement> {
  const file = h("input", { type: "file", id: "restore-file", accept: ".relay" })
  const pass = h("input", { type: "password", id: "restore-pass", autocomplete: "off" })
  let mode: RestoreMode = "merge"
  const make = () => app.act(async () => {
    const result = await exportBackup(app.vault, app.ctx)
    if (result.ok) {
      saveFile(result.value.fileName, result.value.blob)
      app.toast(`Saved ${result.value.fileName} to your downloads. Move it somewhere safe, off this computer if you can.`)
    }
    return result
  })
  const restore = () => app.act(async () => {
    const chosen = file.files?.[0]
    if (!chosen) return { ok: false, message: "Choose a .relay file first." }
    const seen = await inspectBackup(chosen)
    if (!seen.ok) return seen
    const { madeAt, counts } = seen.value
    const what = `${plural(counts.calls ?? 0, "call")} and ${plural(counts.learners ?? 0, "learner")}, saved ${showDateTime(madeAt)}.`
    const question = mode === "replace" ? "Everything in this vault now is removed and replaced by the backup. Back up first if you're not sure." : "For each record, the newer version is kept. Calls you deleted after that backup will come back."
    if (!(await confirmDialog(mode === "replace" ? "Replace this vault?" : "Merge this backup?", [h("p", null, what), h("p", null, question)], mode === "replace" ? "Replace" : "Merge"))) return
    const result = await restoreBackup(app.vault, chosen, pass.value, mode)
    if (!result.ok) return result
    const kept = result.value.conflicts.map((c) => `${c.store}: ${c.keptVault} kept from here, ${c.keptBackup} taken from the backup`).join("; ")
    app.toast(result.value.mode === "replace" ? "Restored. Unlock with the backup's passphrase." : `Merged ${plural(result.value.records, "record")}.${kept ? ` Where both had a version: ${kept}.` : ""}`)
  })
  return section("Backup", h("p", null, last ? `Last backup: ${showDateTime(last)}.` : "You haven't made a backup yet."), h("p", { class: "quiet" }, "A backup stays encrypted, and opens only with the passphrase the vault has when you make it."),
    h("div", { class: "actions" }, button("Back up now", () => void make(), "main")),
    app.writable && h("details", null, h("summary", null, "Restore from a backup"), h("div", { class: "stack" }, field("Backup file", file), field("Passphrase it was made with", pass), field("What to do", select<RestoreMode>("restore-mode", [["merge", "Merge into this vault"], ["replace", "Replace this vault"]], mode, (m) => { mode = m })), h("p", { class: "hint" }, "Every record in the file is checked before anything is changed."), h("div", { class: "actions" }, button("Restore", () => void restore())))))
}

function passphrase(app: App): HTMLElement {
  const input = (id: string, autocomplete: string) => h("input", { type: "password", id, autocomplete })
  const [now, next, again] = [input("pass-now", "current-password"), input("pass-next", "new-password"), input("pass-again", "new-password")]
  const hint = h("p", { class: "hint", "aria-live": "polite" })
  next.addEventListener("input", () => { hint.textContent = passphraseHint(next.value).hint })
  return h("details", null, h("summary", null, "Change passphrase"), h("div", { class: "stack" }, h("p", { class: "note" }, "Back up first. Backups you already have keep the old passphrase."), field("Current passphrase", now), field("New passphrase", next), hint, field("New passphrase again", again),
    h("div", { class: "actions" }, button("Change passphrase", () => void app.act(async () => (next.value !== again.value ? { ok: false, message: "The two new passphrases don't match." } : app.vault.changePassphrase(now.value, next.value)), "Changed. Use the new passphrase from now on."), "main"))))
}

// ---------------------------------------------------------------- Weights (§9.6)

async function weights(app: App): Promise<HTMLElement> {
  const rubric = await activeRubric(app.ctx)
  const versions = await rubricVersions(app.ctx)
  const draft = (app.view.get("weights") as Record<string, number> | undefined) ?? {}
  const value = (id: string) => draft[id] ?? rubric.criteria.find((c) => c.id === id)?.weight ?? 0
  const sum = (axis: "A" | "B") => criteriaFor(rubric, axis).reduce((n, c) => n + value(c.id), 0)
  const totals = { A: h("strong", { class: "time" }), B: h("strong", { class: "time" }) }
  const effect = h("p", { class: "quiet", role: "status" })
  const save = button("Save as a new version", () => void app.act(async () => { const r = await changeWeights(app.ctx, draft); if (r.ok) { app.view.delete("weights"); app.toast(`Saved as ${r.value.version}. ${plural(r.value.rescored, "review")} rescored. Nothing was sent to Gemini.`) } return r }), "main")
  let turn = 0
  const refresh = async () => {
    for (const axis of ["A", "B"] as const) {
      totals[axis].textContent = `${sum(axis)} of 100`
      totals[axis].classList.toggle("error", sum(axis) !== 100)
    }
    const changed = Object.entries(draft).some(([id, w]) => rubric.criteria.find((c) => c.id === id)?.weight !== w)
    save.disabled = !changed || sum("A") !== 100 || sum("B") !== 100
    const mine = ++turn
    const preview = save.disabled ? null : await previewWeights(app.ctx, draft)
    if (mine !== turn) return
    effect.textContent = !changed ? "Change a weight to see how many of your calls would change colour." : preview?.ok ? `${preview.value.changed} of ${plural(preview.value.scored, "scored call")} would change colour.` : "Each axis has to add up to 100."
  }
  const axis = (a: "A" | "B", title: string, r: Rubric) => h("fieldset", null, h("legend", null, title, " ", totals[a]), criteriaFor(r, a).map((c) => {
    const input = h("input", { type: "number", id: `w-${c.id}`, min: 1, max: 60, step: 1, value: value(c.id), on: { input: () => { draft[c.id] = Math.trunc(Number(input.value)); app.view.set("weights", draft); void refresh() } } })
    return h("div", { class: "weight" }, h("label", { for: input.id }, c.name), input)
  }))
  await refresh()
  return section("Rubric weights", h("p", { class: "quiet" }, `Version ${rubric.version}. Changing weights rescores your calls here, without Gemini.`), app.writable && [h("div", { class: "columns" }, axis("A", "Counselling", rubric), axis("B", "Influence", rubric)), effect,
    h("div", { class: "actions" }, save, Object.keys(draft).length > 0 && button("Undo changes", () => { app.view.delete("weights"); void app.render() }, "quiet"),
      versions.length > 1 && select("rubric-version", versions.map((x) => [x.id, x.id === SHIPPED.version ? `${x.id} (original)` : x.id] as const), rubric.version, (id) => void app.act(async () => { app.view.delete("weights"); await useRubric(app.ctx, id) }, "Switched. Your calls were rescored."), "Rubric version"))])
}

// ---------------------------------------------------------------- Lessons (§11.2)

async function lessons(app: App): Promise<HTMLElement> {
  const list = await listLessons(app.ctx)
  return section("Lessons", h("p", { class: "quiet" }, "Rules from your corrections. Only the ones you approved are sent, up to 20 with each message."), list.length ? h("ul", { class: "cards" }, list.map((l) => {
    const text = draft(h("textarea", { id: `lesson-${l.id}`, rows: 2, value: l.text, "aria-label": "Rule", readonly: l.approved || !app.writable }))
    return h("li", { class: "card" }, h("p", { class: "card__meta" }, l.approved ? chip(l.active ? "In use" : "Switched off", l.active ? "good" : "plain") : chip("Waiting for you", "warn"), h("span", { class: "quiet" }, `Used in ${plural(l.timesApplied, "message")} · from ${plural(l.fromCorrectionIds.length, "correction")}`)), text,
      app.writable && h("div", { class: "actions" }, l.approved ? button(l.active ? "Switch off" : "Switch on", () => void app.act(async () => switchLesson(app.ctx, l.id, !l.active))) : button("Approve", () => void app.act(async () => approveLesson(app.ctx, l.id, text.value), "Approved."), "main"), button("Delete", () => void app.act(async () => { await discardLesson(app.ctx, l.id) }, "Deleted."), "quiet")))
  })) : empty("None yet. Relay suggests one when you change a rating or disagree with a flag."))
}

// ---------------------------------------------------------------- Where it lives

async function home(app: App, profile: string, origin: string): Promise<HTMLElement> {
  const { usedBytes, persisted } = await storageInfo().catch(() => ({ usedBytes: null, persisted: false }))
  const name = draft(h("input", { type: "text", id: "profile-name", value: profile, maxlength: 60 }))
  return section("Where this vault lives", h("dl", { class: "facts" }, h("dt", null, "Address"), h("dd", { class: "time" }, origin), h("dt", null, "Space used"), h("dd", null, usedBytes === null ? "Unknown" : `${(usedBytes / 1024 / 1024).toFixed(1)} MB`),
    h("dt", null, "Protected from clean-up"), h("dd", null, persisted ? "Yes. The browser won't clear it to free up space." : "Not yet. The browser may clear it if the disk gets very full, so keep backups. It usually changes to yes after you've used Relay for a while.")),
  field("Browser profile", name, "A page can't read this itself. It's saved in backups so you restore to the right place."), h("div", { class: "actions" }, button("Save name", () => void app.act(async () => { await saveSettings(app.ctx, { browserProfile: name.value.trim() }) }, "Saved."))),
  h("p", { class: "hint" }, "Other projects opened at this same address in this browser profile could read an unlocked vault. Keep the profile for Relay only, with no extensions."))
}

const about = (app: App) => section("About", h("dl", { class: "facts" }, h("dt", null, "Relay"), h("dd", { class: "time" }, BUILD), h("dt", null, "This page"), h("dd", { class: "time" }, app.vault.origin), h("dt", null, "Review prompt"), h("dd", null, VERSIONS.prompts.review), h("dt", null, "Strategy prompt"), h("dd", null, VERSIONS.prompts.strategy), h("dt", null, "Checks"), h("dd", null, `Version ${VERSIONS.detectors}`)))

async function wipe(app: App) {
  const settings = await loadSettings(app.ctx)
  const recent = settings.lastBackupAt && app.ctx.nowMs() - Date.parse(settings.lastBackupAt) < 86_400_000
  if (!(await confirmDialog("Delete the whole vault?", [h("p", null, "Every call, transcript, review, learner and lesson in this browser profile is removed for good."), h("p", { class: "note note--warn" }, recent ? `Your last backup was ${showDateTime(settings.lastBackupAt)}.` : "You have no backup from today. Go back and make one first, unless you're sure."), h("p", { class: "hint" }, "Backups you made earlier are not deleted.")], "Delete everything"))) return
  const result = await app.vault.destroy()
  if (!result.ok) app.toast(result.message, "bad")
}
