/**
 * §4.7. A backup is one readable header line, then every record still encrypted, gzipped. Nothing is decrypted to make
 * one, and it opens only with the passphrase the vault had that day.
 */
import { describe, fail, ok, type Result } from "../domain/result"
import { showDateTime } from "../domain/time"
import type { AuditEvent } from "../domain/types"
import { fromBase64, openBytes, openJson, openVaultKeys, sha256Hex, toBase64, type VaultHeader, type VaultKeys } from "../infra/crypto"
import { countRows, openDatabase, put, rawRows, readHeader, STORE_NAMES, writeRawRows, type Row, type StoreName } from "../infra/db"
import type { Ctx } from "./context"
import { rebuildAll } from "./learners"
import { loadSettings, saveSettings } from "./settings"
import { BUILD, DB_NAME, vaultAllowed, type Vault } from "./vault"

export const BACKUP_VERSION = 1

export type BackupHeader = VaultHeader & {
  format: "relay-backup"
  version: typeof BACKUP_VERSION
  madeAt: string
  build: string
  origin: string
  browserProfile: string
  counts: Record<string, number>
  bodySha256: string
}

type Line = { s: StoreName; id: string; v: number; iv: string; ct: string; x: Record<string, string> }

const gzip = (blob: Blob) => new Response(blob.stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer()
const gunzip = (bytes: Uint8Array<ArrayBuffer>) => new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).text()

function toLine({ store, row }: { store: StoreName; row: Row }): Line {
  const { id, v, iv, ct, ...index } = row
  return { s: store, id, v, iv: toBase64(iv), ct: toBase64(ct), x: index as Record<string, string> }
}
const toRow = (l: Line): { store: StoreName; row: Row } => ({ store: l.s, row: { id: l.id, v: l.v, iv: fromBase64(l.iv), ct: fromBase64(l.ct).buffer, ...l.x } as Row })

export async function exportBackup(vault: Vault, ctx: Ctx): Promise<Result<{ fileName: string; blob: Blob; counts: Record<string, number> }>> {
  if (ctx.mode === "demo") return fail("demo", "The demo has nothing worth backing up.")
  return ctx.exclusive(async () => {
    const raw = vault.raw()
    if (!raw) return fail("locked", "Unlock the vault first.")
    try {
      const settings = await loadSettings(ctx)
      const event: AuditEvent = { id: ctx.id("audit"), at: ctx.now(), what: "backup_exported", callId: null, packetId: null, route: null, ...ctx.stamp() }
      await ctx.write([put("audit", event)])
      // Pieces go straight into Blobs, which the browser can keep on disk, so a large vault doesn't have to fit in memory.
      const pieces: Blob[] = []
      let chunk: string[] = []
      for await (const item of rawRows(raw.idb)) {
        chunk.push(JSON.stringify(toLine(item)), "\n")
        if (chunk.length > 400) pieces.push(new Blob(chunk.splice(0)))
      }
      const body = await gzip(new Blob([...pieces, ...chunk]))
      const header: BackupHeader = {
        ...raw.header, format: "relay-backup", version: BACKUP_VERSION, madeAt: ctx.now(), build: BUILD, origin: settings.origin, browserProfile: settings.browserProfile, counts: await countRows(raw.idb), bodySha256: await sha256Hex(body),
      }
      return ok({ fileName: `relay-${ctx.now().slice(0, 10)}.relay`, blob: new Blob([`${JSON.stringify(header)}\n`, body], { type: "application/octet-stream" }), counts: header.counts })
    } catch (error) {
      return fail("export_failed", "The backup couldn't be made. Your vault is unchanged.", describe(error))
    }
  }).then(async (result) => {
    if (result.ok) await saveSettings(ctx, { lastBackupAt: ctx.now() })
    return result
  })
}

const BROKEN = "This backup is damaged or incomplete. Nothing was changed."

/** Reads only the first line: enough to show what a file is before asking for its passphrase. */
export async function inspectBackup(file: Blob): Promise<Result<BackupHeader>> {
  const start = await file.slice(0, 64 * 1024).text()
  const end = start.indexOf("\n")
  try {
    const header = JSON.parse(start.slice(0, end)) as BackupHeader
    if (end < 0 || header.format !== "relay-backup") throw new Error("not a backup")
    if (header.version > BACKUP_VERSION) return fail("newer", "This backup was made by a newer Relay. Update Relay first. Nothing was changed.")
    for (const key of ["salt", "iterations", "wrappedDEK", "wrappedIndexKey", "vaultId", "bodySha256", "counts"] as const) if (!header[key]) throw new Error(`missing ${key}`)
    return ok(header)
  } catch (error) {
    return fail("not_a_backup", "This isn't a Relay backup. Nothing was changed.", describe(error))
  }
}

export type RestoreMode = "replace" | "merge"
export type Restored = { records: number; mode: RestoreMode; /** Records both sides had, and whose version was kept. */ conflicts: { store: StoreName; keptBackup: number; keptVault: number }[] }

/**
 * Everything is checked before anything is written: the checksum, the passphrase, and every single record. The write is
 * one transaction, so a bad file can't leave a half-restored vault.
 */
export async function restoreBackup(vault: Vault, file: Blob, passphrase: string, mode: RestoreMode): Promise<Result<Restored>> {
  const inspected = await inspectBackup(file)
  if (!inspected.ok) return inspected
  const header = inspected.value
  let rows: { store: StoreName; row: Row }[]
  try {
    const all = new Uint8Array(await file.arrayBuffer())
    const body = all.slice(all.indexOf(10) + 1)
    if ((await sha256Hex(body)) !== header.bodySha256) return fail("damaged", BROKEN, "The checksum doesn't match.")
    rows = (await gunzip(body)).split("\n").filter(Boolean).map((line) => toRow(JSON.parse(line) as Line))
  } catch (error) {
    return fail("damaged", BROKEN, describe(error))
  }
  if (rows.some((r) => !STORE_NAMES.includes(r.store))) return fail("damaged", BROKEN, "It has records Relay doesn't know.")

  const keys = await openVaultKeys(header, passphrase).catch(() => null)
  if (!keys) return fail("wrong_passphrase", `Wrong passphrase for this backup. It needs the one you used on ${showDateTime(header.madeAt)}. Nothing was changed.`)
  const updatedAt = await checkRows(keys, rows).catch((error: unknown) => describe(error))
  if (typeof updatedAt === "string") return fail("damaged", BROKEN, updatedAt)

  const target = await openTarget(vault)
  if (!target.ok) return target
  const { idb, own, close } = target.value
  try {
    if (mode === "replace" || !own) {
      const { format: _f, version: _v, madeAt: _m, build: _b, origin: _o, browserProfile: _p, counts: _c, bodySha256: _s, ...vaultHeader } = header
      await writeRawRows(idb, rows, { clearFirst: true, header: { ...vaultHeader, version: 1 } })
      await vault.reload()
      return ok({ records: rows.length, mode: "replace", conflicts: [] })
    }
    // Two vaults have different keys, so their records and links can't live side by side.
    if (own.vaultId !== header.vaultId) return fail("other_vault", "This backup is from a different vault, so it can only replace this one, not merge into it. Nothing was changed.")
    const merged = await mergeRows(idb, keys, rows, updatedAt)
    // What Relay knows about a learner is worked out from their calls, so work it out again from the merged set.
    if (vault.state.status === "open" && vault.state.writable) await rebuildAll(vault.state.ctx)
    return ok(merged)
  } catch (error) {
    return fail("write_failed", "The restore couldn't be saved. Your vault is as it was before.", describe(error))
  } finally {
    close()
  }
}

/** Decrypts every record as proof that it is whole, and returns when each was last changed. */
async function checkRows(keys: VaultKeys, rows: readonly { store: StoreName; row: Row }[]): Promise<Map<string, string>> {
  const when = new Map<string, string>()
  await Promise.all(rows.map(async ({ store, row }) => {
    const piece = store === "audio" ? /\.(\d+)$/.exec(row.id)?.[1] : undefined
    if (piece !== undefined) await openBytes(keys.dek, store, row.id, row, Number(piece))
    else when.set(`${store}|${row.id}`, (await openJson<{ updatedAt?: string }>(keys.dek, store, row.id, row)).updatedAt ?? "")
  }))
  return when
}

async function openTarget(vault: Vault): Promise<Result<{ idb: IDBDatabase; own: VaultHeader | null; close: () => void }>> {
  if (!vaultAllowed(vault.origin)) return fail("wrong_origin", "A backup can only be restored at your vault's own address.")
  const raw = vault.raw()
  if (raw) return ok({ idb: raw.idb, own: raw.header, close: () => {} })
  const idb = await openDatabase(DB_NAME.real)
  return ok({ idb, own: await readHeader(idb), close: () => idb.close() })
}

/** Newest change wins, record by record. Same vault, so the rows can be copied as they are. */
async function mergeRows(idb: IDBDatabase, keys: VaultKeys, incoming: { store: StoreName; row: Row }[], when: Map<string, string>): Promise<Restored> {
  const mine = new Map<string, Row>()
  for await (const { store, row } of rawRows(idb)) mine.set(`${store}|${row.id}`, row)
  const tally = new Map<StoreName, { keptBackup: number; keptVault: number }>()
  const take: { store: StoreName; row: Row }[] = []
  for (const item of incoming) {
    const key = `${item.store}|${item.row.id}`
    const current = mine.get(key)
    if (!current) {
      take.push(item)
      continue
    }
    if (item.store === "audio" && item.row.id.includes(".")) continue
    const ours = (await openJson<{ updatedAt?: string }>(keys.dek, item.store, current.id, current)).updatedAt ?? ""
    const theirs = when.get(key) ?? ""
    if (ours === theirs) continue
    const t = tally.get(item.store) ?? { keptBackup: 0, keptVault: 0 }
    if (Date.parse(theirs) > Date.parse(ours)) {
      take.push(item)
      t.keptBackup++
    } else t.keptVault++
    tally.set(item.store, t)
  }
  await writeRawRows(idb, take, { clearFirst: false })
  return { records: take.length, mode: "merge", conflicts: [...tally].map(([store, t]) => ({ store, ...t })) }
}
