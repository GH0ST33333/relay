// A list too long for one screen: what I can see is there at once, and nothing jumps, gets lost or lingers while the rest arrive.
import { after, test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { build } from "esbuild"
import { defines } from "../../tools/build.mjs"
import { button, click, closeBrowser, folder, openDemo, PASS, profile, root, shot, steps, unlock } from "./helpers.mjs"

after(closeBrowser)
const CALLS = 240

async function longVault(t) {
  const [maker, file] = [join(root, ".cache/long-vault.mjs"), join(folder(t), "long.relay")]
  mkdirSync(join(root, ".cache"), { recursive: true })
  await build({ absWorkingDir: root, entryPoints: ["tests/e2e/long-vault.ts"], outfile: maker, bundle: true, format: "esm", platform: "node", target: "node22", packages: "external", loader: { ".md": "text", ".json": "json" }, define: defines, logLevel: "warning" })
  const made = spawnSync(process.execPath, [maker, file, String(CALLS)], { cwd: root, encoding: "utf8" })
  assert.equal(made.status, 0, made.stderr)
  return file
}

/** Runs in the page: opens the list from another page, and hands over at the first frame that shows it. */
const helpers = () => {
  window.frame = () => new Promise((r) => requestAnimationFrame(r))
  window.frames = async (n) => { for (let i = 0; i < n; i++) await window.frame() }
  window.list = () => {
    const table = document.querySelector("table.calls")
    return {
      table, rows: () => [...table.querySelectorAll("tbody:not(.sizer) tr")],
      columns: () => [...table.tHead.rows[0].cells].map((c) => c.getBoundingClientRect().left),
    }
  }
  window.openList = async () => {
    location.hash = "#/settings"
    while (document.querySelector("#search")) await window.frame()
    location.hash = "#/calls"
    while (!document.querySelector("#search")) await window.frame()
    return window.list()
  }
  window.apart = (a, b) => Math.max(...a.map((x, i) => Math.abs(x - b[i])))
}

test("a list of 240 calls", async (t) => {
  const step = steps(t)
  const { context, page } = await profile(t)
  await context.addInitScript(helpers)
  await click(page, "Restore a backup instead")
  await page.getByLabel("Backup file").setInputFiles(await longVault(t))
  await page.getByLabel("Passphrase it was made with").fill(PASS)
  await click(page, "Restore")
  await button(page, "Unlock").waitFor()
  await page.reload()
  await unlock(page)
  await page.locator("#search").waitFor()

  await step("a screenful at once, then all the rest, in order, with the columns standing still", async () => {
    const seen = await page.evaluate(async (calls) => {
      const { table, rows, columns } = await openList()
      const [first, start, filled] = [rows().length, columns(), rows().at(-1).getBoundingClientRect().top > innerHeight]
      let moved = 0
      for (let i = 0; i < 200 && rows().length < calls; i++) {
        await frame()
        moved = Math.max(moved, apart(columns(), start))
      }
      await frame()
      const names = rows().map((r) => r.querySelector("a").firstChild.textContent)
      moved = Math.max(moved, apart(columns(), start))
      const held = table.querySelector(".sizer")
      const [height, links] = [held.getBoundingClientRect().height, held.querySelectorAll("a").length]
      held.remove()
      return { first, filled, names, moved, height, links, natural: apart(columns(), start) }
    }, CALLS)
    assert(seen.filled, "the first rows reach past the bottom of the screen")
    assert(seen.first < CALLS / 2, `${seen.first} rows before the first paint`)
    assert.deepEqual(seen.names, Array.from({ length: CALLS }, (_, i) => `R-${String(i + 1).padStart(3, "0")}`))
    assert(seen.moved < 0.5, `a column moved ${seen.moved} px`)
    assert(seen.natural < 0.5, `the hidden rows make a column ${seen.natural} px different from what the list itself needs`)
    assert.deepEqual([seen.height, seen.links], [0, 0], "the rows that hold the widths take no room and lead nowhere")
  })

  await step("only the calls themselves are read out", async () => {
    await page.evaluate(() => openList().then(() => frames(30)))
    assert.equal(await page.getByRole("row").count(), CALLS + 1)
    await shot(page, "33-long-list")
  })

  await step("a search typed while rows are still arriving shows only what matches, and nothing slides", async () => {
    const seen = await page.evaluate(async () => {
      const { rows, columns } = await openList()
      const start = columns()
      const search = document.querySelector("#search")
      const type = async (text) => {
        search.value = text
        search.dispatchEvent(new Event("input"))
        await frames(30)
        return [rows().length, rows().every((r) => /Venkata/.test(r.textContent)), apart(columns(), start) < 0.5]
      }
      return { found: await type("venkata"), count: document.querySelector("[role=status].quiet").textContent, cleared: await type("") }
    })
    assert.deepEqual(seen.found, [3, true, true])
    assert.match(seen.count, /3 calls match "venkata"/)
    assert.deepEqual(seen.cleared, [CALLS, false, true])
  })

  await step("locking while rows are still arriving draws no more of them", async () => {
    const seen = await page.evaluate(async () => {
      const { table, rows } = await openList()
      const first = rows().length
      while (rows().length === first) await frame()
      ;[...document.querySelectorAll("button")].find((b) => b.textContent === "Lock").click()
      while (table.isConnected) await frame()
      const then = rows().length
      await frames(30)
      return { then, later: rows().length, left: document.querySelectorAll("tr").length }
    })
    assert(seen.then < CALLS, "it was still arriving")
    assert.deepEqual([seen.later, seen.left], [seen.then, 0])
    await unlock(page)
    await page.locator("#search").waitFor()
  })

  await step("another tab saving redraws the list without losing my place", async () => {
    const reader = await context.newPage()
    await reader.goto(page.url())
    await unlock(reader)
    await reader.getByText("Relay is open in another tab").waitFor()
    await reader.evaluate(() => frames(40))
    await reader.mouse.move(700, 500)
    await reader.mouse.wheel(0, 7000)
    await reader.waitForFunction(() => window.scrollY === 7000)
    // Every frame counts. Chrome would find its way back to 7000 by itself, after showing me the wrong rows for a moment.
    await reader.evaluate(() => {
      list().table.dataset.before = "yes"
      window.places = new Set()
      const look = () => { window.places.add(Math.round(window.scrollY)); requestAnimationFrame(look) }
      look()
    })
    await page.getByRole("link", { name: "Settings" }).click()
    await click(page, "Save name")
    await reader.locator("table.calls:not([data-before])").waitFor()
    await reader.evaluate(() => frames(30))
    assert.deepEqual(await reader.evaluate(() => [[...window.places], list().rows().length]), [[7000], CALLS])
    await reader.close()
  })

  await step("on a phone every call is a card, with no gap above the first", async () => {
    await page.setViewportSize({ width: 390, height: 844 })
    const seen = await page.evaluate(async (calls) => {
      const { table, rows } = await openList()
      for (let i = 0; i < 200 && rows().length < calls; i++) await frame()
      return { rows: rows().length, gap: rows()[0].getBoundingClientRect().top - table.getBoundingClientRect().top, sideways: document.documentElement.scrollWidth - innerWidth }
    }, CALLS)
    assert.deepEqual(seen, { rows: CALLS, gap: 0, sideways: 0 })
    await page.setViewportSize({ width: 1440, height: 900 })
  })

  await step("a short list is drawn whole, with nothing hidden in it", async () => {
    await click(page, "Lock")
    await openDemo(page)
    assert.deepEqual([await page.locator("table.calls tbody").count(), await page.locator(".sizer").count()], [1, 0])
  })
})
