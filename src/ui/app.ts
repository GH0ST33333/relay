/** Starts Relay, keeps one page on screen, and clears everything the moment the vault locks. */
import { bringUpToDate } from "../services/calls"
import type { Ctx } from "../services/context"
import { finishPending, purgeExpired } from "../services/review"
import { backupDue, loadSettings } from "../services/settings"
import { createVault } from "../services/start"
import { seedDemo } from "../services/demo"
import type { Vault } from "../services/vault"
import { h, mark } from "./dom"
import { callPage } from "./pages/call"
import { callsPage } from "./pages/calls"
import { importPage } from "./pages/import"
import { learnerPage } from "./pages/learner"
import { learnersPage } from "./pages/learners"
import { lockPage } from "./pages/lock"
import { settingsPage } from "./pages/settings"
import { parseRoute, type Route } from "./router"
import { banner, button } from "./components/common"
import { jumpTo } from "./components/evidence"
import { ClipPlayer } from "./components/player"

type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement

export class App {
  /** What's open, selected or half-typed on the current pages. Gone as soon as the vault locks. */
  readonly view = new Map<string, unknown>()
  private turn = 0
  /** The address the page on screen was drawn for. */
  private shown = ""
  private busy = false
  /** Resolves when nothing I clicked is still being saved. */
  private settled: Promise<unknown> = Promise.resolve()
  private readonly toasts = h("div", { class: "toasts", role: "status", "aria-live": "polite" })
  private readonly page = h("div", { class: "page" })

  constructor(readonly vault: Vault, private readonly root: HTMLElement) {}

  start() {
    this.root.replaceChildren(this.page, this.toasts)
    this.vault.onState(() => this.onVaultState())
    this.vault.onOtherTabSaved(() => void this.render())
    window.addEventListener("hashchange", () => {
      window.scrollTo(0, 0)
      this.clearErrors()
      for (const kept of this.view.values()) if (kept instanceof ClipPlayer) kept.pause()
      void this.render()
    })
    for (const type of ["pointerdown", "keydown"] as const) window.addEventListener(type, () => this.vault.touch(), { passive: true, capture: true })
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) this.vault.checkIdle()
    })
    window.addEventListener("keydown", (event) => this.shortcut(event))
    void this.vault.start()
  }

  get ctx(): Ctx {
    if (this.vault.state.status !== "open") throw new Error("The vault is locked")
    return this.vault.state.ctx
  }
  get demo(): boolean {
    return this.vault.state.status === "open" && this.vault.state.mode === "demo"
  }
  get writable(): boolean {
    return this.vault.state.status === "open" && this.vault.state.writable
  }

  private wasOpen = false
  private wasDemo = false
  private async onVaultState() {
    const open = this.vault.state.status === "open"
    if (!open && this.wasOpen) this.forget()
    // With no vault there is no page to come back to.
    if (this.vault.state.status === "absent") history.replaceState(null, "", "#/calls")
    if (open && !this.wasOpen) {
      this.wasOpen = true
      if (this.writable) await this.afterUnlock()
      // Unlocking returns me to the page I was on. The demo and the vault never share one.
      if (this.demo || this.wasDemo || parseRoute(location.hash).page === "calls") history.replaceState(null, "", "#/calls")
      this.wasDemo = this.demo
    }
    await this.render()
  }

  /** §4.4: nothing decrypted may stay behind, on screen or in memory. */
  private forget() {
    this.wasOpen = false
    this.turn++
    // Stops any sound and lets go of the recording's address in memory.
    for (const kept of this.view.values()) if (kept instanceof ClipPlayer) kept.dispose()
    this.view.clear()
    // Answered "no" rather than just removed: whatever asked is still waiting, and nothing else can run until it hears back.
    for (const dialog of document.querySelectorAll("dialog")) dialog.dispatchEvent(new Event("cancel", { cancelable: true }))
    this.page.replaceChildren()
    this.toasts.replaceChildren()
    this.shown = ""
    document.title = "Relay"
  }

  private async afterUnlock() {
    try {
      await purgeExpired(this.ctx)
      const finished = await finishPending(this.ctx)
      const whole = await bringUpToDate(this.ctx)
      if (whole) this.toast(`Relay now keeps a review's findings after a small fix, so ${whole === 1 ? "one review has" : `${whole} reviews have`} theirs back.`)
      if (finished) this.toast(`Finished checking ${finished === 1 ? "an answer" : `${finished} answers`} you pasted before Relay closed.`)
    } catch (error) {
      this.toast(error instanceof Error ? error.message : "Something went wrong while opening the vault.", "bad")
    }
  }

  go(hash: string) {
    if (location.hash === hash) void this.render()
    else location.hash = hash
  }

  async openDemo() {
    const result = await this.vault.openDemo(seedDemo)
    if (!result.ok) this.toast(result.message, "bad")
  }

  /** Runs something I clicked, one at a time. If it fails, it says so and leaves the page as it was, with what I typed. */
  async act(work: () => Promise<{ ok: boolean; message?: string } | void>, done?: string): Promise<boolean> {
    if (this.busy) return false
    const saving = this.run(work, done)
    this.settled = saving
    const good = await saving
    if (good) await this.render()
    return good
  }

  private async run(work: () => Promise<{ ok: boolean; message?: string } | void>, done?: string): Promise<boolean> {
    this.busy = true
    this.clearErrors()
    document.body.setAttribute("aria-busy", "true")
    let good = true
    try {
      const result = await work()
      good = !result || result.ok
      if (result && !result.ok) this.toast(result.message ?? "That didn't work.", "bad")
      else if (done) this.toast(done)
    } catch (error) {
      good = false
      this.toast(error instanceof Error ? error.message : "That didn't work. Nothing was changed.", "bad")
    } finally {
      this.busy = false
      document.body.removeAttribute("aria-busy")
    }
    return good
  }

  /** Pressing Lock right after Save must not lose the save. */
  private async lock() {
    await this.settled
    this.vault.lock("manual")
  }

  toast(text: string, tone: "plain" | "bad" = "plain") {
    const note = h("div", { class: `toast toast--${tone}` }, h("span", null, text), button("Dismiss", () => note.remove(), "quiet"))
    // The same words again replace the old note instead of piling up.
    for (const old of this.toasts.children) if (old.firstElementChild?.textContent === text) old.remove()
    this.toasts.append(note)
    while (this.toasts.childElementCount > 3) this.toasts.firstElementChild?.remove()
    if (tone === "plain") setTimeout(() => note.remove(), 6000)
  }

  /** An error stays up until I move on, never longer. */
  private clearErrors() {
    this.toasts.querySelectorAll(".toast--bad").forEach((el) => el.remove())
  }

  async render(): Promise<void> {
    const turn = ++this.turn
    const { state } = this.vault
    if (state.status !== "open") {
      this.page.replaceChildren(lockPage(this))
      return
    }
    const route = parseRoute(location.hash)
    let body: HTMLElement
    let due = false
    try {
      body = await this.build(route)
      due = !this.demo && backupDue(await loadSettings(this.ctx), this.ctx.nowMs())
    } catch (error) {
      if (this.vault.state.status !== "open") return
      body = h("div", { class: "empty" }, h("h1", null, "This page couldn't be opened"), h("p", null, error instanceof Error ? error.message : String(error)), h("p", null, "Your data hasn't been changed."))
    }
    // A newer render has started, or the vault locked while this one was reading.
    if (turn !== this.turn || this.vault.state.status !== "open") return
    const keep = this.shown === location.hash ? this.remember() : null
    this.shown = location.hash
    this.page.replaceChildren(this.header(route), ...this.banners(due), h("main", { id: "main" }, body))
    if (keep) this.restore(keep)
    // A link to one line: go there once, not on every redraw.
    if (route.page === "call" && route.turn) {
      history.replaceState(null, "", `#/call/${route.id}`)
      this.shown = location.hash
      jumpTo(route.turn)
    }
  }

  private build(route: Route): Promise<HTMLElement> {
    switch (route.page) {
      case "call": return callPage(this, route.id)
      case "learners": return learnersPage(this)
      case "learner": return learnerPage(this, route.id)
      case "import": return importPage(this)
      case "settings": return settingsPage(this)
      default: return callsPage(this, this.shown === location.hash)
    }
  }

  private header(route: Route) {
    const link = (label: string, hash: string, pages: Route["page"][]) => h("a", { href: hash, "aria-current": pages.includes(route.page) ? "page" : null }, label)
    return h("header", { class: "top" },
      h("a", { class: "brand", href: "#/calls" }, mark(22), "Relay"),
      this.demo && h("span", { class: "tag tag--sample" }, "Sample data"),
      h("nav", { "aria-label": "Main" }, link("Calls", "#/calls", ["calls", "call"]), link("Learners", "#/learners", ["learners", "learner"]), link("Settings", "#/settings", ["settings"])),
      h("div", { class: "top__end" },
        !this.demo && this.writable && h("a", { class: "button button--main", href: "#/import" }, "Import a call"),
        button(this.demo ? "Leave demo" : "Lock", () => void this.lock())),
    )
  }

  private banners(due: boolean): HTMLElement[] {
    const list: (HTMLElement | false)[] = [
      !this.writable && banner("Relay is open in another tab. This tab can only read.", button("Take over here", () => void this.vault.takeOver())),
      this.writable && due && banner("It's been a week since your last backup. If this browser profile is lost, a backup is the only copy.", h("a", { class: "button", href: "#/settings" }, "Back up")),
    ]
    return list.filter((b) => b !== false)
  }

  /** Sections I can fold, named by their heading. The "More" menu isn't one: it closes once I've picked something. */
  private sections(): [string, HTMLDetailsElement][] {
    const seen = new Map<string, number>()
    return [...this.page.querySelectorAll<HTMLDetailsElement>("details:not(.menu)")].map((el) => {
      const title = el.querySelector("summary")?.textContent ?? ""
      seen.set(title, (seen.get(title) ?? 0) + 1)
      return [`${title}#${seen.get(title)}`, el]
    })
  }

  /** A redraw must not lose my place: scroll positions, open sections, the focused control and anything half-typed. */
  private remember() {
    const active = document.activeElement
    return {
      open: new Map(this.sections().map(([key, el]) => [key, el.open])),
      typed: [...this.page.querySelectorAll<Control>("[data-draft]")].filter((el) => el.value !== el.dataset.draft).map((el) => ({ id: el.id, saved: el.dataset.draft, value: el.value })),
      scroll: [...document.querySelectorAll<HTMLElement>("[data-keep]")].map((el) => [el.dataset.keep ?? "", el.scrollTop] as const),
      focus: active instanceof HTMLElement && active.id ? active.id : null,
      caret: active instanceof HTMLTextAreaElement || (active instanceof HTMLInputElement && active.type === "text") ? active.selectionStart : null,
      y: window.scrollY,
    }
  }
  private restore(keep: ReturnType<App["remember"]>) {
    for (const [key, el] of this.sections()) el.open = keep.open.get(key) ?? el.open
    for (const { id, saved, value } of keep.typed) {
      const el = document.getElementById(id) as Control | null
      if (!el || el.dataset.draft !== saved) continue
      el.value = value
      for (const type of ["input", "change"]) el.dispatchEvent(new Event(type))
    }
    for (const [key, top] of keep.scroll) {
      const el = document.querySelector<HTMLElement>(`[data-keep="${key}"]`)
      if (el) el.scrollTop = top
    }
    window.scrollTo(0, keep.y)
    if (!keep.focus) return
    const el = document.getElementById(keep.focus)
    el?.focus({ preventScroll: true })
    if (keep.caret !== null && (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement)) el.setSelectionRange(keep.caret, keep.caret)
  }

  /** §13.3, the parts that exist in Phase 1. Never while typing or composing Hindi. */
  private shortcut(event: KeyboardEvent) {
    const typing = event.target instanceof HTMLElement && (event.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName))
    if (event.isComposing || typing || event.metaKey || event.ctrlKey || event.altKey || this.vault.state.status !== "open") return
    if (event.key === "/") {
      const search = document.querySelector<HTMLInputElement>("input[type=search]")
      if (search) {
        event.preventDefault()
        search.focus()
      }
    } else if (event.key === "n" && !this.demo && this.writable) this.go("#/import")
  }
}

const root = document.getElementById("app")
if (root) new App(createVault(), root).start()
