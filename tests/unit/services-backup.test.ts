import "fake-indexeddb/auto"
import { describe, test } from "node:test"
import assert from "node:assert/strict"
import { AADHAAR, PHONE } from "./helpers"
import { browser } from "./fake-platform"
import { DB_NAME, Vault } from "../../src/services/vault"
import { backupDue, loadSettings } from "../../src/services/settings"
import { overrideRating } from "../../src/services/review"
import { learnerView, newLearner } from "../../src/services/learners"
import { runDeletion } from "../../src/services/deletion"
import { exportBackup, inspectBackup, restoreBackup } from "../../src/services/backup"
import type { Ctx } from "../../src/services/context"
import { deleteDatabase, put, STORE_NAMES } from "../../src/infra/db"
import { ctxOf, freshBrowser, good, opened, PASS, reviewed, rows, view } from "./session"

freshBrowser()

describe("backup and restore (§4.7)", () => {
  async function filled() {
    const o = await opened()
    const l = await newLearner(o.ctx, { displayName: "Asha Verma", phone: PHONE })
    await o.ctx.write([put("learners", l)])
    const id = await reviewed(o.ctx, "F02", { learnerId: l.id })
    return { ...o, l, id }
  }
  const plain = async (ctx: Ctx) => Object.fromEntries(await Promise.all(STORE_NAMES.filter((s) => s !== "audio" && s !== "settings").map(async (s) => [s, await ctx.db.all(s)] as const)))

  test("export, then restore into an empty browser profile: every record is identical", async () => {
    const { vault, ctx } = await filled()
    const { blob, fileName } = good(await exportBackup(vault, ctx))
    const before = await plain(ctx)
    assert.equal(fileName, "relay-2026-12-28.relay")
    const text = await blob.text()
    for (const secret of ["Asha", PHONE, "wife se baat", AADHAAR]) assert(!text.includes(secret))
    const header = good(await inspectBackup(blob))
    assert.deepEqual([header.format, header.origin, header.browserProfile, header.counts.calls], ["relay-backup", "http://localhost:41730", "Relay", 1])

    vault.lock("manual")
    vault.raw()?.idb.close()
    await deleteDatabase(DB_NAME.real)
    const fresh = new Vault(browser().tab())
    await fresh.start()
    assert.equal(fresh.state.status, "absent")
    assert.equal((await restoreBackup(fresh, blob, "wrong passphrase here", "replace")).ok, false)
    good(await restoreBackup(fresh, blob, PASS, "replace"))
    assert.equal(fresh.state.status, "locked")
    good(await fresh.unlock(PASS))
    assert.deepEqual(await plain(ctxOf(fresh)), before)
  })
  test("a damaged, cut-off or foreign file changes nothing", async () => {
    const { vault, ctx } = await filled()
    const { blob } = good(await exportBackup(vault, ctx))
    const bytes = new Uint8Array(await blob.arrayBuffer())
    const before = await rows(vault)
    const flipped = bytes.slice()
    flipped[flipped.length - 40]! ^= 1
    for (const bad of [new Blob([flipped]), new Blob([bytes.slice(0, bytes.length - 100)]), new Blob(["hello"]), new Blob([]), new Blob([JSON.stringify({ format: "relay-backup", version: 1 }), "\n"])]) {
      const r = await restoreBackup(vault, bad, PASS, "replace")
      assert.equal(r.ok, false)
      assert.match(r.ok ? "" : r.message, /Nothing was changed/)
    }
    assert.deepEqual(await rows(vault), before)
    assert.equal(vault.state.status, "open")
  })
  test("one record swapped inside a resealed file is still caught", async () => {
    const { vault, ctx } = await filled()
    const { blob } = good(await exportBackup(vault, ctx))
    const bytes = new Uint8Array(await blob.arrayBuffer())
    const cut = bytes.indexOf(10)
    const header = JSON.parse(new TextDecoder().decode(bytes.slice(0, cut))) as { bodySha256: string }
    const lines = (await new Response(new Blob([bytes.slice(cut + 1)]).stream().pipeThrough(new DecompressionStream("gzip"))).text()).split("\n").filter(Boolean).map((l) => JSON.parse(l) as { s: string; id: string; iv: string; ct: string })
    const [a, b] = lines.filter((l) => l.s === "findings")
    ;[a!.ct, b!.ct, a!.iv, b!.iv] = [b!.ct, a!.ct, b!.iv, a!.iv]
    const body = await new Response(new Blob([lines.map((l) => JSON.stringify(l)).join("\n")]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer()
    header.bodySha256 = [...new Uint8Array(await crypto.subtle.digest("SHA-256", body))].map((x) => x.toString(16).padStart(2, "0")).join("")
    const r = await restoreBackup(vault, new Blob([JSON.stringify(header), "\n", body]), PASS, "replace")
    assert.equal(r.ok ? "" : r.code, "damaged")
  })
  test("merge keeps the newer version of each record, brings back what's missing, and says what it did", async () => {
    const { vault, ctx, b, l, id } = await filled()
    const { blob } = good(await exportBackup(vault, ctx))
    b.clock.advance(60_000)
    good(await overrideRating(ctx, id, "A.discovery", { rating: 1, status: "rated", note: "" }, "other"))
    const extra = await reviewed(ctx, "F01", { learnerId: l.id })
    const r = good(await restoreBackup(vault, blob, PASS, "merge"))
    assert(r.conflicts.some((c) => c.store === "reviews" && c.keptVault === 1 && c.keptBackup === 0))
    assert.equal((await view(ctx, id)).review?.ratings.find((x) => x.criterionId === "A.discovery")?.myOverride?.rating, 1)
    assert((await view(ctx, extra)).review)
    good(await runDeletion(ctx, { kind: "call", id }))
    good(await restoreBackup(vault, blob, PASS, "merge"))
    assert.equal((await view(ctx, id)).review?.ratings.find((x) => x.criterionId === "A.discovery")?.myOverride, null)
    assert((await learnerView(ctx, l.id))!.records.promises.length > 0)
  })
  test("another vault's backup can replace, not merge", async () => {
    const { vault, ctx } = await filled()
    const { blob } = good(await exportBackup(vault, ctx))
    vault.lock("manual")
    vault.raw()?.idb.close()
    await deleteDatabase(DB_NAME.real)
    const other = await opened()
    const r = await restoreBackup(other.vault, blob, PASS, "merge")
    assert.equal(r.ok ? "" : r.code, "other_vault")
  })
  test("a reminder after seven days", async () => {
    const { ctx, b, vault } = await filled()
    assert.equal(backupDue(await loadSettings(ctx), b.clock.now()), false)
    b.clock.advance(7 * 86_400_000)
    assert.equal(backupDue(await loadSettings(ctx), b.clock.now()), true)
    vault.lock("manual")
    good(await vault.unlock(PASS))
    good(await exportBackup(vault, ctxOf(vault)))
    assert.equal(backupDue(await loadSettings(ctxOf(vault)), b.clock.now()), false)
  })
})
