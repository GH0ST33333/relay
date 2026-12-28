/** Part 4: creating, unlocking and locking the vault, and which tab may write to it. */
import { rubricOnFirstRun } from "./rubrics"
import { Ctx, type Mode } from "./context"
import { defaultSettings, loadSettings, REVIEW_RULES, tick } from "./settings"
import { makeId, RANDOM_BYTES } from "../domain/ids"
import { describe, fail, ok, type Result } from "../domain/result"
import { toIstIso } from "../domain/time"
import type { Settings } from "../domain/types"
import { createVaultKeys, MIN_PASSPHRASE, openVaultKeys, randomBytes, rewrapVaultKeys, type VaultHeader, type VaultKeys } from "../infra/crypto"
import { deleteDatabase, openDatabase, put, readHeader, VaultDb, writeHeader } from "../infra/db"
import type { Platform } from "../infra/platform"

export const DB_NAME: Record<Mode, string> = { real: "relay-vault", demo: "relay-demo" }
export const VAULT_ORIGIN = __RELAY_VAULT_ORIGIN__
export const BUILD = __RELAY_BUILD__

/**
 * §2.3 asks Relay to refuse a real vault on *.github.io. This is stricter: the one local address is allowed and nothing
 * else is, so a copy hosted anywhere, or the same page opened as a file, can only ever be a demo.
 */
export const vaultAllowed = (origin: string) => origin === VAULT_ORIGIN

const WRONG_LIMIT = 5
const WRONG_WAIT_MS = 30_000
/** Demo data is fictional and public, so its key is too. It still goes through the real encryption. */
export const DEMO_PASSPHRASE = "relay demo, fictional calls only"
const DEMO_ITERATIONS = 1000

export type VaultState =
  | { status: "loading" }
  | { status: "demo_only" }
  | { status: "absent" }
  | { status: "locked"; reason: LockReason | null; waitUntil: number | null }
  | { status: "open"; mode: Mode; ctx: Ctx; writable: boolean; header: VaultHeader }

export type LockReason = "manual" | "idle" | "other_tab" | "updated"

export class Vault {
  state: VaultState = { status: "loading" }
  private idb: IDBDatabase | null = null
  private demoIdb: IDBDatabase | null = null
  private header: VaultHeader | null = null
  private wrong = 0
  private waitUntil: number | null = null
  private writable = false
  private releaseWriter: () => void = () => {}
  private channel: ReturnType<Platform["openChannel"]> | null = null
  /** Work that was still running when the vault locked must not be able to save afterwards. */
  private endSession: () => void = () => {}
  private lastActivity = 0
  private cancelIdle: () => void = () => {}
  private autoLockMs = 15 * 60_000
  private readonly listeners = new Set<() => void>()
  private readonly changed = new Set<() => void>()

  constructor(private readonly platform: Platform) {}

  get origin() {
    return this.platform.origin
  }

  /** Called whenever `state` changes. */
  onState(listener: () => void) {
    this.listeners.add(listener)
  }
  /** Called when another tab saved something, so this tab's page is out of date. */
  onOtherTabSaved(listener: () => void) {
    this.changed.add(listener)
  }

  private set(state: VaultState) {
    this.state = state
    for (const listener of this.listeners) listener()
  }

  async start(): Promise<void> {
    if (!vaultAllowed(this.platform.origin)) return this.set({ status: "demo_only" })
    await this.openReal()
    this.set(this.header ? { status: "locked", reason: null, waitUntil: this.waitUntil } : { status: "absent" })
  }

  private async openReal(): Promise<IDBDatabase> {
    this.idb ??= await openDatabase(DB_NAME.real, undefined, { onSuperseded: () => { this.idb = null; this.lock("updated") } })
    this.header = await readHeader(this.idb)
    return this.idb
  }

  // -------------------------------------------------------------- Create, unlock, lock

  async create(passphrase: string, options: { browserProfile: string }): Promise<Result<null>> {
    if (!vaultAllowed(this.platform.origin)) return fail("wrong_origin", `Your real vault only opens at ${VAULT_ORIGIN}. This page can only show the demo.`)
    if ([...passphrase].length < MIN_PASSPHRASE) return fail("too_short", `The passphrase needs at least ${MIN_PASSPHRASE} characters.`)
    try {
      const idb = await this.openReal()
      if (this.header) return fail("exists", "There is already a vault here. Unlock it instead.")
      const now = this.platform.clock.now()
      const { header, keys } = await createVaultKeys(passphrase, { vaultId: makeId("vault", now, randomBytes(RANDOM_BYTES)), createdAt: toIstIso(now) })
      const db = new VaultDb(idb, keys)
      const settings = defaultSettings(toIstIso(now), { browserProfile: options.browserProfile.trim(), origin: this.platform.origin, consent: tick(toIstIso(now)), reviewRules: REVIEW_RULES })
      const rubric = rubricOnFirstRun(toIstIso(now))
      await db.write([put("settings", { ...settings, activeRubric: rubric.id }), put("rubrics", rubric)])
      // The header goes in last: without it there is no vault, so a failure before this leaves nothing half-made.
      await writeHeader(idb, header)
      this.header = header
      await this.platform.persist().catch(() => false)
      await this.enter("real", idb, header, keys)
      return ok(null)
    } catch (error) {
      return fail("create_failed", "The vault couldn't be created. Nothing was saved. Try again.", describe(error))
    }
  }

  async unlock(passphrase: string): Promise<Result<null>> {
    const now = this.platform.clock.now()
    if (this.waitUntil && now < this.waitUntil) return fail("wait", `Too many tries. Wait ${Math.ceil((this.waitUntil - now) / 1000)} seconds.`)
    try {
      const idb = await this.openReal()
      if (!this.header) {
        // Deleted from another tab since this page was opened.
        this.set({ status: "absent" })
        return fail("absent", "There is no vault in this browser profile any more.")
      }
      const keys = await openVaultKeys(this.header, passphrase).catch(() => null)
      if (!keys) {
        this.wrong++
        // Slows casual guessing at my own keyboard. It is not a security boundary: PBKDF2 is (§4.4).
        this.waitUntil = this.wrong % WRONG_LIMIT === 0 ? now + WRONG_WAIT_MS : null
        this.set({ status: "locked", reason: null, waitUntil: this.waitUntil })
        return fail("wrong_passphrase", "Wrong passphrase.")
      }
      this.wrong = 0
      this.waitUntil = null
      await this.enter("real", idb, this.header, keys)
      return ok(null)
    } catch (error) {
      return fail("unlock_failed", "The vault couldn't be opened. Your data hasn't been changed. Reload the page and try again.", describe(error))
    }
  }

  private async enter(mode: Mode, idb: IDBDatabase, header: VaultHeader, keys: VaultKeys) {
    let session = true
    this.endSession = () => { session = false }
    const ctx: Ctx = new Ctx(mode, new VaultDb(idb, keys), this.platform.clock, () => (!session ? "locked" : this.writable ? "yes" : "other_tab"), () => this.channel?.post("changed"))
    if (mode === "real") {
      this.channel = this.platform.openChannel("relay-vault", (message) => {
        if (message === "locked") this.lock("other_tab", false)
        else for (const listener of this.changed) listener()
      })
      await this.claimWriter(false)
    } else this.writable = true
    const settings: Settings = await loadSettings(ctx)
    this.autoLockMs = settings.autoLockMinutes * 60_000
    this.set({ status: "open", mode, ctx, writable: this.writable, header })
    if (mode === "real") this.watchIdle()
  }

  /** Forgets every key and everything read with them. The page then clears itself (§4.4). */
  lock(reason: LockReason, tellOthers = true) {
    if (this.state.status !== "open") return
    const wasReal = this.state.mode === "real"
    this.endSession()
    this.cancelIdle()
    this.releaseWriter()
    this.releaseWriter = () => {}
    this.writable = false
    if (tellOthers && wasReal && reason !== "updated") this.channel?.post("locked")
    this.channel?.close()
    this.channel = null
    this.demoIdb?.close()
    this.demoIdb = null
    this.set(vaultAllowed(this.platform.origin) ? (this.header ? { status: "locked", reason: wasReal ? reason : null, waitUntil: this.waitUntil } : { status: "absent" }) : { status: "demo_only" })
  }

  async changePassphrase(current: string, next: string): Promise<Result<null>> {
    if (this.state.status !== "open" || this.state.mode !== "real" || !this.idb || !this.header) return fail("locked", "Unlock the vault first.")
    if (!this.writable) return fail("read_only", "Another tab is saving. Take over here first.")
    if ([...next].length < MIN_PASSPHRASE) return fail("too_short", `The new passphrase needs at least ${MIN_PASSPHRASE} characters.`)
    const header = await rewrapVaultKeys(this.header, current, next).catch(() => null)
    if (!header) return fail("wrong_passphrase", "The current passphrase is wrong. Nothing was changed.")
    try {
      await writeHeader(this.idb, header)
    } catch (error) {
      return fail("save_failed", "The new passphrase couldn't be saved. The old one still works.", describe(error))
    }
    this.header = header
    this.set({ ...this.state, header })
    return ok(null)
  }

  // -------------------------------------------------------------- Demo

  /** Starts from an empty demo database every time. It can't touch the real one: different name, different key. */
  async openDemo(seed: (ctx: Ctx) => Promise<void>): Promise<Result<null>> {
    try {
      this.lock("manual")
      await deleteDatabase(DB_NAME.demo)
      const idb = await openDatabase(DB_NAME.demo)
      this.demoIdb = idb
      const now = toIstIso(this.platform.clock.now())
      const { header, keys } = await createVaultKeys(DEMO_PASSPHRASE, { vaultId: "vlt_demo", createdAt: now, iterations: DEMO_ITERATIONS })
      const db = new VaultDb(idb, keys)
      const rubric = rubricOnFirstRun(now)
      await db.write([put("settings", defaultSettings(now, { origin: this.platform.origin, browserProfile: "Demo", consent: tick(now), activeRubric: rubric.id, reviewRules: REVIEW_RULES })), put("rubrics", rubric)])
      await writeHeader(idb, header)
      await seed(new Ctx("demo", db, this.platform.clock, () => "yes", () => {}))
      await this.enter("demo", idb, header, keys)
      return ok(null)
    } catch (error) {
      return fail("demo_failed", "The demo couldn't be opened. Reload the page and try again.", describe(error))
    }
  }

  // -------------------------------------------------------------- One writer at a time (§2.3)

  private async claimWriter(steal: boolean) {
    const { held, release } = await this.platform.acquireWriter(`${DB_NAME.real}-writer`, steal, () => {
      this.writable = false
      if (this.state.status === "open") this.set({ ...this.state, writable: false })
    })
    this.writable = held
    this.releaseWriter = release
  }

  async takeOver(): Promise<void> {
    if (this.state.status !== "open" || this.state.mode !== "real") return
    await this.claimWriter(true)
    this.set({ ...this.state, writable: this.writable })
  }

  // -------------------------------------------------------------- Idle lock (§4.4)

  setAutoLock(minutes: number) {
    this.autoLockMs = minutes * 60_000
    if (this.state.status === "open" && this.state.mode === "real") this.watchIdle()
  }

  /** The page calls this on a key press or a click. It only notes the time: no timer is touched. */
  touch() {
    this.lastActivity = this.platform.clock.now()
  }

  /** When the page becomes visible again: a sleeping laptop doesn't run timers, so check the clock. */
  checkIdle() {
    if (this.state.status === "open" && this.state.mode === "real" && this.platform.clock.now() - this.lastActivity >= this.autoLockMs) this.lock("idle")
  }

  /** One timer, set for the moment the vault would lock. It re-arms only when it fires, so idle Relay does nothing. */
  private watchIdle() {
    this.cancelIdle()
    this.touch()
    const arm = (ms: number) => {
      this.cancelIdle = this.platform.clock.after(ms, () => {
        const left = this.autoLockMs - (this.platform.clock.now() - this.lastActivity)
        if (left <= 0) this.lock("idle")
        else arm(left)
      })
    }
    arm(this.autoLockMs)
  }

  /** For backup and restore, which work on the encrypted rows directly. */
  raw(): { idb: IDBDatabase; header: VaultHeader } | null {
    return this.idb && this.header ? { idb: this.idb, header: this.header } : null
  }

  /** Deletes the whole vault. The page asks twice before calling this (§4.8). */
  async destroy(): Promise<Result<null>> {
    if (this.state.status !== "open" || this.state.mode !== "real" || !this.writable) return fail("read_only", "Unlock the vault, in the tab that is saving, before deleting it.")
    this.lock("manual")
    this.idb?.close()
    this.idb = null
    const error = await deleteDatabase(DB_NAME.real).then(() => null, describe)
    await this.reload()
    return error === null ? ok(null) : fail("delete_failed", "The vault couldn't be deleted. Close other Relay tabs and try again.", error)
  }

  /** After a restore the header on disk is a different one, so read it again and stay locked. */
  async reload(): Promise<void> {
    this.lock("manual")
    this.header = null
    await this.openReal()
    this.set(this.header ? { status: "locked", reason: null, waitUntil: null } : { status: "absent" })
  }
}
