/** What every service function needs: an unlocked database, a clock, IDs, and one safe way to write. */
import { makeId, RANDOM_BYTES, type IdKind } from "../domain/ids"
import { toIstIso } from "../domain/time"
import { SCHEMA_VERSION, type Stamped } from "../domain/types"
import type { Clock } from "../infra/clock"
import { randomBytes } from "../infra/crypto"
import type { Op, VaultDb } from "../infra/db"

export type Mode = "real" | "demo"

/** Why this tab can't save right now, or "yes". */
export type CanWrite = "yes" | "other_tab" | "locked"

export class ReadOnlyError extends Error {
  constructor(why: Exclude<CanWrite, "yes">) {
    super(why === "locked" ? "The vault is locked, so nothing was saved. Unlock it and try again." : "Relay is open in another tab, and only one tab can save. Use \"Take over\" to save from here.")
    this.name = "ReadOnlyError"
  }
}

export class Ctx {
  private queue: Promise<unknown> = Promise.resolve()

  constructor(readonly mode: Mode, readonly db: VaultDb, readonly clock: Clock, private readonly canWrite: () => CanWrite, private readonly onWrite: () => void) {}

  nowMs = () => this.clock.now()
  now = () => toIstIso(this.clock.now())
  id = (kind: IdKind) => makeId(kind, this.clock.now(), randomBytes(RANDOM_BYTES))
  stamp = (): Stamped => ({ createdAt: this.now(), updatedAt: this.now(), schemaVersion: SCHEMA_VERSION })

  async write(ops: Op[]): Promise<void> {
    const can = this.canWrite()
    if (can !== "yes") throw new ReadOnlyError(can)
    await this.db.write(ops)
    this.onWrite()
  }

  /** Runs one read-then-write at a time, so two quick clicks can't both read the old state (§5.15). */
  exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work)
    this.queue = run.catch(() => undefined)
    return run
  }
}
