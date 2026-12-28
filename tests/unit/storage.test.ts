import "fake-indexeddb/auto"
import { describe, test } from "node:test"
import assert from "node:assert/strict"
import { PHONE } from "./helpers"
import {
  AUDIO_CHUNK_BYTES, createVaultKeys, fromBase64, KDF_ITERATIONS, openJson, openVaultKeys, randomBytes, rewrapVaultKeys, sealJson, sha256Hex, toBase64, type VaultHeader,
} from "../../src/infra/crypto"
import {
  countRows, del, deleteDatabase, ensureStore, MIGRATIONS, openDatabase, put, rawRows, readHeader, STORE_NAMES, upgradeRecord, VaultDb, writeHeader, writeRawRows, type Migration, type Row, type StoreName,
} from "../../src/infra/db"
import { SCHEMA_VERSION } from "../../src/domain/types"

/** Real strength is tested once below; everything else uses few rounds so the suite stays quick. */
const FAST = 1000
const PASS = "a long test passphrase"
let n = 0
async function vault(name = `t${++n}`) {
  const idb = await openDatabase(name)
  const { header, keys } = await createVaultKeys(PASS, { vaultId: "vlt_1", createdAt: "2026-12-28T10:00:00+05:30", iterations: FAST })
  await writeHeader(idb, header)
  return { name, idb, header, keys, db: new VaultDb(idb, keys) }
}
const rec = (id: string, more: Record<string, unknown> = {}) => ({ id, createdAt: "2026-12-28T10:00:00+05:30", updatedAt: "2026-12-28T10:00:00+05:30", schemaVersion: SCHEMA_VERSION, ...more })

describe("keys (§4.1)", () => {
  test("600,000 rounds by default; right passphrase opens, wrong ones all fail the same way", async () => {
    const { header, keys } = await createVaultKeys(PASS, { vaultId: "v", createdAt: "" })
    assert.equal(header.iterations, KDF_ITERATIONS)
    assert.equal(KDF_ITERATIONS, 600_000)
    const sealed = await sealJson(keys.dek, "s", "i", { a: 1 })
    assert.deepEqual(await openJson((await openVaultKeys(header, PASS)).dek, "s", "i", sealed), { a: 1 })
    const errors = new Set<string>()
    for (const wrong of ["", "x", `${PASS} `, PASS.toUpperCase()]) await openVaultKeys(header, wrong).then(() => assert.fail(), (e: Error) => errors.add(`${e.name}|${e.message}`))
    assert.equal(errors.size, 1)
  })
  test("keys in memory can't be exported", async () => {
    const { keys } = await createVaultKeys(PASS, { vaultId: "v", createdAt: "", iterations: FAST })
    for (const key of [keys.dek, keys.indexKey]) {
      assert.equal(key.extractable, false)
      await assert.rejects(crypto.subtle.exportKey("raw", key))
    }
  })
  test("the header holds nothing usable, and the two wrapped keys can't be swapped", async () => {
    const { header } = await createVaultKeys(PASS, { vaultId: "v", createdAt: "", iterations: FAST })
    await assert.rejects(openVaultKeys({ ...header, wrappedDEK: header.wrappedIndexKey, wrappedIndexKey: header.wrappedDEK }, PASS))
    await assert.rejects(openVaultKeys({ ...header, vaultId: "other" }, PASS))
  })
  test("a new passphrase re-wraps the same keys: old fails, new works, data untouched", async () => {
    const v = await vault()
    await v.db.write([put("calls", rec("cal_1", { secret: "hello" }))])
    const before = await collect(v.idb)
    const next = await rewrapVaultKeys(v.header, PASS, "another long passphrase")
    await writeHeader(v.idb, next)
    await assert.rejects(openVaultKeys(next, PASS))
    const keys = await openVaultKeys(next, "another long passphrase")
    assert.equal((await new VaultDb(v.idb, keys).get<{ secret: string }>("calls", "cal_1"))?.secret, "hello")
    assert.deepEqual(await collect(v.idb), before, "no record was re-encrypted")
    assert.equal(next.iterations, KDF_ITERATIONS, "an old, weaker vault is brought up to strength")
    await assert.rejects(rewrapVaultKeys(next, "wrong passphrase", "yet another passphrase"))
  })
  test("the same passphrase typed in two Unicode forms is the same passphrase", async () => {
    const { header } = await createVaultKeys("caf\u00e9 au lait 123", { vaultId: "v", createdAt: "", iterations: FAST })
    await openVaultKeys(header, "cafe\u0301 au lait 123")
  })
  test("base64 and hashes round-trip", async () => {
    const bytes = new Uint8Array(100_000).map((_, i) => (i * 7919) % 256)
    assert.equal(randomBytes(12).length, 12)
    assert.deepEqual(fromBase64(toBase64(bytes)), bytes)
    assert.equal(await sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
  })
})

async function collect(idb: IDBDatabase): Promise<{ store: StoreName; row: Row }[]> {
  const out: { store: StoreName; row: Row }[] = []
  for await (const r of rawRows(idb)) out.push(r)
  return out
}

describe("records on disk (§4.2, §4.3)", () => {
  const secrets = { name: "Asha Verma", phone: PHONE, quote: "EMI ka issue nahi hai", amount: "1,20,000", hindi: "परीक्षा कब है" }
  test("nothing readable: no names, digits, quotes or amounts, in any encoding, in any store", async () => {
    const v = await vault()
    const learner = "lrn_secretlink"
    const phoneIndex = await v.db.code("phone", PHONE)
    await v.db.write(STORE_NAMES.filter((s) => s !== "audio").map((store, i) => put(store, rec(`${store}_${i}`, { ...secrets, learnerId: learner, callId: "cal_link", reviewId: "rev_link", batchId: "bat_link", phoneIndex, startedAt: "2026-12-14T16:45:12+05:30" }))))
    await v.db.putAudio({ ...rec("aud_1"), callId: "cal_link", mime: "audio/mpeg", sizeBytes: 9, chunks: 1 } as never, new TextEncoder().encode(secrets.quote))
    const rows = await collect(v.idb)
    assert.equal(rows.length, STORE_NAMES.length + 1)
    const needles = [...Object.values(secrets), learner, "cal_link", "16:45", "2026-12-28T10"]
    const forms = needles.flatMap((s) => [new TextEncoder().encode(s), Uint8Array.from(Buffer16(s))])
    for (const { store, row } of rows) {
      const texts = Object.values(row).filter((x): x is string => typeof x === "string").join("\n")
      for (const s of needles) assert(!texts.includes(s), `${store}: ${s} is readable`)
      for (const f of forms) assert(!contains(new Uint8Array(row.ct), f), store)
      for (const key of Object.keys(row)) assert(["id", "v", "iv", "ct", "day", "learnerId", "callId", "reviewId", "batchId", "phoneIndex", "leadIndex"].includes(key), `${store} stores ${key} in the open`)
    }
    const call = rows.find((r) => r.store === "calls")?.row
    assert.equal(call?.day, "2026-12-14", "the call date is the one readable value (§4.5)")
  })
  test("moving a ciphertext to another record or store makes it unreadable", async () => {
    const v = await vault()
    await v.db.write([put("calls", rec("cal_a", { x: 1 })), put("calls", rec("cal_b", { x: 2 })), put("lessons", rec("cal_a", { x: 3 }))])
    const rows = await collect(v.idb)
    const find = (store: string, id: string) => rows.find((r) => r.store === store && r.row.id === id)?.row as Row
    await writeRawRows(v.idb, [{ store: "calls", row: { ...find("calls", "cal_b"), id: "cal_a" } }], { clearFirst: false })
    await assert.rejects(v.db.get("calls", "cal_a"))
    await writeRawRows(v.idb, [{ store: "calls", row: find("lessons", "cal_a") }], { clearFirst: false })
    await assert.rejects(v.db.get("calls", "cal_a"))
  })
  test("one flipped bit is noticed", async () => {
    const v = await vault()
    await v.db.write([put("calls", rec("cal_a", { x: 1 }))])
    const [first] = await collect(v.idb)
    assert(first)
    new Uint8Array(first.row.ct)[3]! ^= 1
    await writeRawRows(v.idb, [first], { clearFirst: false })
    await assert.rejects(v.db.get("calls", "cal_a"))
  })
  test("10,000 encryptions, 10,000 different IVs", async () => {
    const v = await vault()
    const ivs = new Set<string>()
    for (let i = 0; i < 100; i++) for (const s of await Promise.all(Array.from({ length: 100 }, () => sealJson(v.keys.dek, "s", "i", 1)))) ivs.add(toBase64(s.iv))
    assert.equal(ivs.size, 10_000)
  })
  test("links are found by value and stored as codes; the same value has a different code in each store", async () => {
    const v = await vault()
    await v.db.write([put("calls", rec("cal_1", { learnerId: "lrn_1" })), put("calls", rec("cal_2", { learnerId: "lrn_2" })), put("questions", rec("qst_1", { learnerId: "lrn_1" }))])
    assert.deepEqual((await v.db.by<"calls", { id: string }>("calls", "learnerId", "lrn_1")).map((c) => c.id), ["cal_1"])
    const codes = (await collect(v.idb)).filter((r) => r.row.id === "cal_1" || r.row.id === "qst_1").map((r) => r.row.learnerId)
    assert.notEqual(codes[0], codes[1])
    const code = await v.db.code("phone", PHONE)
    await v.db.write([put("learners", rec("lrn_1", { phoneIndex: code }))])
    assert.equal((await v.db.by("learners", "phoneIndex", await v.db.code("phone", PHONE))).length, 1)
  })
  test("a write is all or nothing", async () => {
    const v = await vault()
    await v.db.write([put("calls", rec("cal_1"))])
    const bad = rec("x", { self: null as unknown }) as Record<string, unknown> & { id: string }
    bad.self = bad
    await assert.rejects(v.db.write([put("calls", rec("cal_2")), del("calls", "cal_1"), put("reviews", bad)]))
    assert.deepEqual((await v.db.all<{ id: string }>("calls")).map((c) => c.id), ["cal_1"])
  })
})

describe("stored recordings (§5.6)", () => {
  test("1 MB pieces, each sealed on its own; pieces can't be reordered or lost unnoticed", async () => {
    const v = await vault()
    const data = new Uint8Array(AUDIO_CHUNK_BYTES * 2 + 5)
    for (let i = 0; i < data.length; i += 4096) data[i] = i % 251
    const manifest = { ...rec("aud_1"), callId: "cal_1", mime: "audio/mpeg", sizeBytes: data.length, chunks: 3 }
    await v.db.putAudio(manifest, data)
    assert.deepEqual(new Uint8Array(await (await v.db.getAudio(manifest)).arrayBuffer()), data)
    assert.deepEqual((await v.db.by("audio", "callId", "cal_1")).length, 1)
    const rows = (await collect(v.idb)).filter((r) => r.store === "audio")
    const piece = (i: number) => rows.find((r) => r.row.id === `aud_1.${i}`)?.row as Row
    await writeRawRows(v.idb, [{ store: "audio", row: { ...piece(1), id: "aud_1.0" } }, { store: "audio", row: { ...piece(0), id: "aud_1.1" } }], { clearFirst: false })
    await assert.rejects(v.db.getAudio(manifest))
    await v.db.write([del("audio", "aud_1.2")])
    await assert.rejects(v.db.getAudio(manifest), /Part 3|operation/i)
  })
})

describe("migrations (§4.6)", () => {
  const next: Migration = { version: 2, up: (db, tx) => { ensureStore(db, tx, "calls", ["learnerId", "day", "extra"]); ensureStore(db, tx, "bookmarks", ["callId"]) } }
  test("a vault from the previous version opens with everything in it, and running the step twice is harmless", async () => {
    const v = await vault()
    await v.db.write([put("calls", rec("cal_1", { x: 1, startedAt: "2026-12-14T16:45:00+05:30" }))])
    const before = await collect(v.idb)
    v.idb.close()
    const upgraded = await openDatabase(v.name, [...MIGRATIONS, next])
    assert.equal(upgraded.version, 2)
    assert(upgraded.objectStoreNames.contains("bookmarks"))
    assert.deepEqual(await collect(upgraded), before)
    const header = await readHeader(upgraded)
    assert.equal((await new VaultDb(upgraded, await openVaultKeys(header as VaultHeader, PASS)).get<{ x: number }>("calls", "cal_1"))?.x, 1)
    upgraded.close()
    const again = await openDatabase(v.name, [...MIGRATIONS, next, { version: 3, up: next.up }])
    assert.deepEqual(await collect(again), before)
  })
  test("an old record is brought up to date as it is read, step by step", () => {
    const upgrades = { 1: (_: StoreName, r: Record<string, unknown>) => ({ ...r, b: "added" }), 2: (_: StoreName, r: Record<string, unknown>) => ({ ...r, c: `${String(r.b)} again` }) }
    assert.deepEqual(upgradeRecord("calls", { id: "x", schemaVersion: 1 } as Record<string, unknown>, upgrades, 3), { id: "x", schemaVersion: 3, b: "added", c: "added again" })
    assert.throws(() => upgradeRecord("calls", { id: "x", schemaVersion: 1 }, {}, 2), /No upgrade/)
  })
  test("another tab's upgrade closes this one instead of blocking it", async () => {
    const v = await vault()
    v.idb.close()
    let told = false
    await openDatabase(v.name, MIGRATIONS, { onSuperseded: () => { told = true } })
    await openDatabase(v.name, [...MIGRATIONS, next])
    assert(told)
  })
  test("deleting the database removes everything", async () => {
    const v = await vault()
    v.idb.close()
    await deleteDatabase(v.name)
    const fresh = await openDatabase(v.name)
    assert.equal(await readHeader(fresh), null)
    assert.deepEqual(await countRows(fresh), {})
  })
})

const contains = (hay: Uint8Array, needle: Uint8Array) => {
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer
    return true
  }
  return false
}
/** UTF-16, the way a browser might keep a string. */
function Buffer16(s: string): number[] {
  return [...s].flatMap((c) => { const u = c.charCodeAt(0); return [u & 255, u >> 8] })
}
