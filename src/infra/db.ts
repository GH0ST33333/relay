/**
 * IndexedDB, wrapped just enough: numbered migrations, sealed records, and one write call that is all-or-nothing.
 *
 * On disk every row is { id, v, iv, ct } plus the index values listed in STORES. Links between records are stored
 * as HMAC codes. The call date is the one readable value, which §4.5 accepts.
 */
import {
  AUDIO_CHUNK_BYTES, blind, openBytes, openJson, sealBytes, sealJson, type Sealed, type VaultHeader, type VaultKeys,
} from "./crypto"
import { SCHEMA_VERSION, type AudioManifest } from "../domain/types"
import { istDay } from "../domain/time"

type IndexKind = "link" | "coded" | "day"

/** §4.5, plus `checks` and `references`, which §7.5 and §9.8 need somewhere to live. */
export const STORES = {
  learners: { phoneIndex: "coded", leadIndex: "coded" },
  calls: { learnerId: "link", day: "day" },
  transcripts: { callId: "link" },
  reviews: { callId: "link" },
  findings: { callId: "link", reviewId: "link" },
  questions: { learnerId: "link" },
  promises: { learnerId: "link" },
  hypotheses: { learnerId: "link" },
  plans: { learnerId: "link", callId: "link" },
  meetings: { learnerId: "link" },
  outcomes: { learnerId: "link" },
  corrections: { callId: "link" },
  lessons: {},
  playbook: {},
  rubrics: {},
  prompts: {},
  batches: {},
  jobs: { batchId: "link", callId: "link" },
  packets: { callId: "link" },
  practice: {},
  experiments: {},
  recalibrations: {},
  audio: { callId: "link" },
  waveforms: { callId: "link" },
  settings: {},
  audit: {},
  checks: { callId: "link" },
  references: {},
} as const satisfies Record<string, Record<string, IndexKind>>

export type StoreName = keyof typeof STORES
export const STORE_NAMES = Object.keys(STORES) as StoreName[]
const META = "meta"
const HEADER_KEY = "header"

export type Row = { id: string } & Sealed & Record<string, unknown>

// ---------------------------------------------------------------- Migrations (§4.6)

/**
 * Each entry runs once, inside IndexedDB's own upgrade transaction, and must be safe to run twice. It can only
 * change stores and indexes: the contents are encrypted and the vault is locked at that point. A change to what is
 * *inside* a record goes in UPGRADES below and happens as the record is read.
 * Rule: never delete user data here without asking for a backup first.
 */
export type Migration = { version: number; up: (db: IDBDatabase, tx: IDBTransaction) => void }

export function ensureStore(db: IDBDatabase, tx: IDBTransaction, name: string, indexes: string[]): void {
  const store = db.objectStoreNames.contains(name) ? tx.objectStore(name) : db.createObjectStore(name, { keyPath: "id" })
  for (const index of indexes) if (!store.indexNames.contains(index)) store.createIndex(index, index)
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    up(db, tx) {
      ensureStore(db, tx, META, [])
      for (const name of STORE_NAMES) ensureStore(db, tx, name, Object.keys(STORES[name]))
    },
  },
]

/** Record-shape upgrades: UPGRADES[n] turns a version-n record into version n+1. */
export type Upgrades = Record<number, (store: StoreName, record: Record<string, unknown>) => Record<string, unknown>>
export const UPGRADES: Upgrades = {}

export function upgradeRecord<T>(store: StoreName, record: T, upgrades: Upgrades = UPGRADES, target = SCHEMA_VERSION): T {
  let current = record as Record<string, unknown>
  while (typeof current.schemaVersion === "number" && current.schemaVersion < target) {
    const from = current.schemaVersion
    const up = upgrades[from]
    if (!up) throw new Error(`No upgrade from record version ${from}`)
    current = { ...up(store, current), schemaVersion: from + 1 }
  }
  return current as T
}

// ---------------------------------------------------------------- Opening

const request = <T>(req: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error("IndexedDB request failed"))
  })

const finished = (tx: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error ?? new Error("The write was undone"))
    tx.onerror = () => reject(tx.error ?? new Error("The write failed"))
  })

export type OpenHooks = {
  /** Another tab wants to upgrade or delete the database, so this one has to let go. */
  onSuperseded?: () => void
}

export function openDatabase(name: string, migrations: Migration[] = MIGRATIONS, hooks: OpenHooks = {}): Promise<IDBDatabase> {
  const version = Math.max(...migrations.map((m) => m.version))
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, version)
    req.onupgradeneeded = (event) => {
      const tx = req.transaction
      if (!tx) return
      for (const migration of [...migrations].sort((a, b) => a.version - b.version)) {
        if (migration.version > event.oldVersion) migration.up(req.result, tx)
      }
    }
    req.onsuccess = () => {
      const db = req.result
      db.onversionchange = () => {
        db.close()
        hooks.onSuperseded?.()
      }
      resolve(db)
    }
    req.onerror = () => reject(req.error ?? new Error("Could not open the database"))
    req.onblocked = () => reject(new Error("Relay is open in another tab. Close it and try again."))
  })
}

export function deleteDatabase(name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.deleteDatabase(name)
    req.onsuccess = () => resolve()
    req.onerror = () => reject(req.error ?? new Error("Could not delete the database"))
    // The other tab gets `versionchange` and closes, so this resolves on its own shortly after.
    req.onblocked = () => undefined
  })
}

export async function readHeader(db: IDBDatabase): Promise<VaultHeader | null> {
  const row = await request(db.transaction(META).objectStore(META).get(HEADER_KEY))
  return row ? (row as { header: VaultHeader }).header : null
}

export async function writeHeader(db: IDBDatabase, header: VaultHeader): Promise<void> {
  const tx = db.transaction(META, "readwrite", { durability: "strict" })
  tx.objectStore(META).put({ id: HEADER_KEY, header })
  await finished(tx)
}

/** Every row of every store, still encrypted. For backups and for tests that look at what is really on disk. */
export async function* rawRows(db: IDBDatabase): AsyncGenerator<{ store: StoreName; row: Row }> {
  for (const store of STORE_NAMES) {
    // Recordings are stored in 1 MB pieces, so those come a few at a time.
    const batch = store === "audio" ? 8 : 200
    let after: string | null = null
    for (;;) {
      const range: IDBKeyRange | null = after === null ? null : IDBKeyRange.lowerBound(after, true)
      const rows = (await request(db.transaction(store).objectStore(store).getAll(range, batch))) as Row[]
      for (const row of rows) yield { store, row }
      const last = rows.at(-1)
      if (!last || rows.length < batch) break
      after = last.id
    }
  }
}

export async function countRows(db: IDBDatabase): Promise<Record<string, number>> {
  const tx = db.transaction(STORE_NAMES)
  const pairs = await Promise.all(STORE_NAMES.map(async (s) => [s, await request(tx.objectStore(s).count())] as const))
  return Object.fromEntries(pairs.filter(([, n]) => n > 0))
}

/** Writes rows that are already sealed, and optionally a header, in one transaction. */
export async function writeRawRows(
  db: IDBDatabase,
  rows: { store: StoreName; row: Row }[],
  options: { clearFirst: boolean; header?: VaultHeader },
): Promise<void> {
  const tx = db.transaction([META, ...STORE_NAMES], "readwrite", { durability: "strict" })
  if (options.clearFirst) for (const name of STORE_NAMES) tx.objectStore(name).clear()
  if (options.header) tx.objectStore(META).put({ id: HEADER_KEY, header: options.header })
  for (const { store, row } of rows) tx.objectStore(store).put(row)
  await finished(tx)
}

// ---------------------------------------------------------------- Reading and writing records

export type Op =
  | { op: "put"; store: StoreName; value: { id: string } }
  | { op: "delete"; store: StoreName; id: string }

export const put = <T extends { id: string }>(store: StoreName, value: T): Op => ({ op: "put", store, value })
export const del = (store: StoreName, id: string): Op => ({ op: "delete", store, id })

/** An unlocked database. Dropping the last reference to it is what locking means. */
export class VaultDb {
  constructor(readonly idb: IDBDatabase, private readonly keys: VaultKeys) {}

  async get<T>(store: StoreName, id: string): Promise<T | null> {
    const row = await request(this.idb.transaction(store).objectStore(store).get(id))
    return row ? this.open<T>(store, row as Row) : null
  }

  async all<T>(store: StoreName): Promise<T[]> {
    const rows = await request(this.idb.transaction(store).objectStore(store).getAll())
    return Promise.all((rows as Row[]).map((row) => this.open<T>(store, row)))
  }

  /** Records whose index field equals `value`. The caller passes the plain value; the code is worked out here. */
  async by<S extends StoreName, T>(store: S, index: keyof (typeof STORES)[S] & string, value: string): Promise<T[]> {
    const kind = (STORES[store] as Record<string, IndexKind>)[index]
    const key = kind === "link" ? await blind(this.keys.indexKey, `${store}.${index}`, value) : value
    const rows = await request(this.idb.transaction(store).objectStore(store).index(index).getAll(key))
    return Promise.all((rows as Row[]).map((row) => this.open<T>(store, row)))
  }

  /**
   * All or nothing. Everything is encrypted before the transaction opens, because IndexedDB closes a transaction
   * that is left waiting for anything else.
   */
  async write(ops: Op[]): Promise<void> {
    if (!ops.length) return
    const ready = await Promise.all(ops.map(async (op) => (op.op === "put" ? { ...op, row: await this.seal(op.store, op.value) } : op)))
    const tx = this.idb.transaction([...new Set(ops.map((op) => op.store))], "readwrite", { durability: "strict" })
    const done = finished(tx)
    try {
      for (const op of ready) {
        const store = tx.objectStore(op.store)
        if (op.op === "put") store.put(op.row)
        else store.delete(op.id)
      }
    } catch (error) {
      tx.abort()
      await done.catch(() => undefined)
      throw error
    }
    await done
  }

  /** §4.3: phone numbers and lead IDs are looked up by code, never by value. */
  code(field: "phone" | "lead", value: string): Promise<string> {
    return blind(this.keys.indexKey, field, value)
  }

  private open<T>(store: StoreName, row: Row): Promise<T> {
    return openJson<T>(this.keys.dek, store, row.id, row).then((record) => upgradeRecord(store, record))
  }

  private async seal(store: StoreName, value: { id: string }): Promise<Row> {
    return { id: value.id, ...(await sealJson(this.keys.dek, store, value.id, value)), ...(await this.indexValues(store, value)) }
  }

  private async indexValues(store: StoreName, value: object): Promise<Record<string, string>> {
    const record = value as Record<string, unknown>
    const out: Record<string, string> = {}
    for (const [index, kind] of Object.entries(STORES[store]) as [string, IndexKind][]) {
      if (kind === "day") {
        if (typeof record.startedAt === "string") out[index] = istDay(Date.parse(record.startedAt))
      } else if (typeof record[index] === "string") {
        out[index] = kind === "link" ? await blind(this.keys.indexKey, `${store}.${index}`, record[index]) : record[index]
      }
    }
    return out
  }

  // -------------------------------------------------------------- Audio (§4.2, §5.6), only when I tick "keep audio"

  async putAudio(manifest: AudioManifest, data: Uint8Array<ArrayBuffer>): Promise<void> {
    const rows: Row[] = [await this.seal("audio", manifest)]
    for (let i = 0; i < manifest.chunks; i++) {
      const part = data.slice(i * AUDIO_CHUNK_BYTES, (i + 1) * AUDIO_CHUNK_BYTES)
      const id = `${manifest.id}.${i}`
      rows.push({ id, ...(await sealBytes(this.keys.dek, "audio", id, part, i)) })
    }
    await writeRawRows(this.idb, rows.map((row) => ({ store: "audio", row })), { clearFirst: false })
  }

  async getAudio(manifest: AudioManifest): Promise<Blob> {
    const store = this.idb.transaction("audio").objectStore("audio")
    const rows = await Promise.all(
      Array.from({ length: manifest.chunks }, (_, i) => request(store.get(`${manifest.id}.${i}`)) as Promise<Row | undefined>),
    )
    const whole = rows.filter((row): row is Row => row !== undefined)
    if (whole.length < rows.length) throw new Error(`Part ${rows.findIndex((row) => !row) + 1} of the recording is missing`)
    return new Blob(await Promise.all(whole.map((row, i) => openBytes(this.keys.dek, "audio", row.id, row, i))), { type: manifest.mime })
  }
}

export const audioChunkIds = (manifest: AudioManifest) => Array.from({ length: manifest.chunks }, (_, i) => `${manifest.id}.${i}`)
