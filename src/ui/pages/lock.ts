/** Before the vault is open: unlock, set up, restore, or look at the demo. Nothing else is reachable from here (§2.3). */
import { restoreBackup } from "../../services/backup"
import { CONSENTS, passphraseHint } from "../../services/settings"
import { VAULT_ORIGIN, type LockReason } from "../../services/vault"
import type { App } from "../app"
import { button, checkbox, field } from "../components/common"
import { h, mark } from "../dom"

/** §2.3: the limits, said plainly next to the control they apply to. */
export const THREAT = "Encryption protects your vault while it's locked. It can't protect an open page from a harmful browser extension, a compromised computer or someone at your keyboard."

const REASONS: Record<LockReason, string | null> = {
  manual: null, idle: "Locked after a while without activity.", other_tab: "Locked from another tab.", updated: "Relay was updated in another tab. Reload this page before unlocking.",
}

export function lockPage(app: App): HTMLElement {
  const { state } = app.vault
  const demo = button("Open the demo", () => void app.openDemo())
  const shell = (...body: Parameters<typeof h>[2][]) => h("main", { class: "lock", id: "main" }, h("div", { class: "lock__brand" }, mark(40), h("h1", null, "Relay"), demo), ...body)
  if (state.status === "demo_only") {
    return shell(h("p", null, "This address only has the demo, with made-up calls."), h("p", null, "Your own vault opens on your Mac, at ", h("code", null, VAULT_ORIGIN), "."))
  }
  if (state.status === "absent") return shell(app.view.get("restoring") ? restoreForm(app) : setUp(app))
  if (state.status !== "locked") return shell()
  return shell(unlockForm(app, state.reason), h("p", { class: "hint" }, THREAT))
}

function unlockForm(app: App, reason: LockReason | null): HTMLElement {
  const error = h("p", { class: "error", role: "alert" })
  const input = h("input", { type: "password", id: "passphrase", autocomplete: "current-password", autofocus: true, required: true })
  const go = h("button", { type: "submit", class: "button button--main" }, "Unlock")
  const form = h("form", {
    class: "stack",
    on: {
      submit: (event) => {
        event.preventDefault()
        go.disabled = true
        go.textContent = "Unlocking…"
        void app.vault.unlock(input.value).then((result) => {
          if (result.ok) return
          // The page was redrawn by the state change, so write to whatever is on screen now.
          const now = document.querySelector<HTMLElement>(".lock .error") ?? error
          now.textContent = result.message
          document.querySelector<HTMLInputElement>("#passphrase")?.focus()
          go.disabled = false
          go.textContent = "Unlock"
        })
      },
    },
  }, reason && REASONS[reason] && h("p", { class: "quiet" }, REASONS[reason]), field("Passphrase", input), error, go)
  queueMicrotask(() => input.focus())
  return form
}

function setUp(app: App): HTMLElement {
  const first = h("input", { type: "password", id: "new-passphrase", autocomplete: "new-password", on: { input: () => check() } })
  const second = h("input", { type: "password", id: "new-passphrase-again", autocomplete: "new-password", on: { input: () => check() } })
  const profile = h("input", { type: "text", id: "profile", value: "Chrome, profile Relay", maxlength: 60 })
  const strength = h("p", { class: "hint", "aria-live": "polite" }, "Four or five unrelated words work well.")
  const error = h("p", { class: "error", role: "alert" })
  const ticks = new Set<string>()
  const create = h("button", { type: "submit", class: "button button--main", disabled: true }, "Create vault")
  const check = () => {
    const hint = passphraseHint(first.value)
    strength.textContent = first.value ? hint.hint : "Four or five unrelated words work well."
    const same = first.value === second.value
    error.textContent = second.value && !same ? "The two passphrases don't match yet." : ""
    create.disabled = !(hint.ok && same && ticks.size === CONSENTS.length)
  }
  return h("form", {
    class: "stack",
    on: {
      submit: (event) => {
        event.preventDefault()
        create.disabled = true
        create.textContent = "Creating…"
        void app.vault.create(first.value, { browserProfile: profile.value }).then((result) => {
          if (result.ok) return
          error.textContent = result.message
          create.textContent = "Create vault"
          check()
        })
      },
    },
  },
  h("h2", null, "Set up your vault"),
  h("p", { class: "quiet" }, "Your calls are encrypted with this passphrase and stay in this browser."),
  field("Passphrase", first), strength, field("Passphrase again", second),
  h("p", { class: "note note--warn" }, h("strong", null, "Nobody can reset it. "), "If you forget the passphrase, your calls are gone, unless you have a backup and remember the passphrase it was made with."),
  field("Browser profile", profile, "For your own records, and for restoring a backup in the right place."),
  h("fieldset", null, h("legend", null, "Before you import real calls"), ...CONSENTS.map((c) => checkbox(`consent-${c.key}`, c.text, false, (on) => { if (on) ticks.add(c.key); else ticks.delete(c.key); check() }))),
  h("p", { class: "hint" }, "Relay saves the date and these exact words. It can't check them for you: a paid account or an existing recording isn't permission."),
  error, h("div", { class: "actions" }, create, button("Restore a backup instead", () => { app.view.set("restoring", true); void app.render() }, "quiet")),
  h("p", { class: "hint" }, THREAT))
}

function restoreForm(app: App): HTMLElement {
  const file = h("input", { type: "file", id: "backup-file", accept: ".relay" })
  const pass = h("input", { type: "password", id: "backup-passphrase", autocomplete: "off" })
  const error = h("p", { class: "error", role: "alert" })
  const go = h("button", { type: "submit", class: "button button--main" }, "Restore")
  return h("form", {
    class: "stack",
    on: {
      submit: (event) => {
        event.preventDefault()
        const chosen = file.files?.[0]
        if (!chosen) {
          error.textContent = "Choose a .relay file first."
          return
        }
        go.disabled = true
        go.textContent = "Checking every record…"
        void restoreBackup(app.vault, chosen, pass.value, "replace").then((result) => {
          if (result.ok) {
            app.view.delete("restoring")
            app.toast(`Restored ${result.value.records} records. Unlock with the backup's passphrase.`)
            void app.render()
            return
          }
          error.textContent = result.message
          go.disabled = false
          go.textContent = "Restore"
        })
      },
    },
  }, h("h2", null, "Restore a backup"), field("Backup file", file), field("Passphrase it was made with", pass), error, h("div", { class: "actions" }, go, button("Back", () => { app.view.delete("restoring"); void app.render() }, "quiet")))
}
