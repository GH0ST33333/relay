// Every page at the three sizes in §13.4: nothing spills sideways, everything has a name, and all text can be read.
import { after, describe, test } from "node:test"
import assert from "node:assert/strict"
import { join } from "node:path"
import { button, click, closeBrowser, createVault, folder, fresh, importRecording, openCall, openDemo, profile, shot, tab, toneRecording } from "./helpers.mjs"

after(closeBrowser)

/** Runs in the page. Returns what's wrong, in words. */
function inspect() {
  const problems = []
  const visible = (el) => el.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true }) && el.getClientRects().length > 0
  const label = (el) => `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""}${el.className && typeof el.className === "string" ? `.${el.className.split(" ").join(".")}` : ""} "${(el.textContent ?? "").trim().slice(0, 30)}"`
  if (document.documentElement.scrollWidth > innerWidth) {
    const wide = [...document.querySelectorAll("#main *")].filter((el) => visible(el) && el.getBoundingClientRect().right > innerWidth + 1 && !el.closest(".table-wrap, .tabs, .preview")).slice(0, 3)
    problems.push(`page is ${document.documentElement.scrollWidth - innerWidth}px too wide: ${wide.map(label).join("; ")}`)
  }
  const ids = [...document.querySelectorAll("[id]")].map((el) => el.id)
  for (const id of new Set(ids.filter((id, i) => ids.indexOf(id) !== i))) problems.push(`two elements share the id ${id}`)
  for (const el of document.querySelectorAll("button, a[href], input, select, textarea, summary, [role=tab]")) {
    if (!visible(el)) continue
    const name = el.getAttribute("aria-label") || el.labels?.[0]?.textContent || (["INPUT", "SELECT", "TEXTAREA"].includes(el.tagName) ? "" : el.textContent)
    if (!name?.trim()) problems.push(`no name: ${label(el)}`)
    const box = el.getBoundingClientRect()
    if (el.matches("button:not(.link), .button, select") && (box.height < 24 || box.width < 24)) problems.push(`too small to press (${Math.round(box.width)}×${Math.round(box.height)}): ${label(el)}`)
  }

  const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true })
  const rgba = (css) => { canvas.clearRect(0, 0, 1, 1); canvas.fillStyle = css; canvas.fillRect(0, 0, 1, 1); const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data; return [r, g, b, a / 255] }
  const over = (top, under) => top.slice(0, 3).map((c, i) => c * top[3] + under[i] * (1 - top[3]))
  const luminance = (c) => { const [r, g, b] = c.map((v) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 }); return 0.2126 * r + 0.7152 * g + 0.0722 * b }
  const background = (el) => { const layers = []; for (let n = el; n; n = n.parentElement) { const c = rgba(getComputedStyle(n).backgroundColor); if (c[3] > 0) layers.push(c); if (c[3] === 1) break } return layers.reverse().reduce((under, layer) => over(layer, under), [6, 7, 8]) }
  const seen = new Set()
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    const el = node.parentElement
    if (!node.data.trim() || !el || !visible(el) || el.closest(".spoken, :disabled, option, [aria-hidden=true]")) continue
    const style = getComputedStyle(el)
    const under = background(el)
    const [a, b] = [luminance(over(rgba(style.color), under)), luminance(under)].sort((x, y) => y - x)
    const ratio = (a + 0.05) / (b + 0.05)
    const size = parseFloat(style.fontSize)
    const need = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700) ? 3 : 4.5
    const key = `${style.color}|${under.join()}|${need}`
    if (ratio < need && !seen.has(key)) { seen.add(key); problems.push(`contrast ${ratio.toFixed(2)} (needs ${need}): ${label(el)}`) }
  }
  return problems
}

const SIZES = [["1440×900", 1440, 900], ["1280×800", 1280, 800], ["390×844", 390, 844]]
const TABS = ["Check", "Scores", "Learner", "Strategist", "Questions", "Promises", "Flags", "Raw"]

describe("every page, at every size", { concurrency: true }, () => {
  for (const [name, width, height] of SIZES) test(name, async (t) => {
    const { page } = await profile(t, { viewport: { width, height } })
    const found = []
    const look = async (where) => {
      found.push(...(await page.evaluate(inspect)).map((p) => `${where}: ${p}`))
      await shot(page, `look-${width}-${where.replaceAll(" ", "-")}`)
    }
    await look("setup")
    await openDemo(page)
    await look("calls")
    await openCall(page, "R-007")
    for (const each of TABS) {
      await tab(page, each)
      await look(`call ${each}`)
    }
    await openCall(page, "R-008")
    await page.getByLabel("Paste Gemini's answer here").waitFor()
    await look("exchange")
    for (const who of ["R-005", "R-004"]) {
      await page.getByRole("link", { name: "Learners" }).click()
      await page.getByRole("link", { name: who }).click()
      await page.getByRole("region", { name: "Before you call" }).waitFor()
      await page.getByText("Details, privacy and contact").click()
      await look(`learner ${who}`)
    }
    await page.getByRole("link", { name: "Learners" }).click()
    await page.getByRole("table").waitFor()
    await look("learners")
    await click(page, "Leave demo")
    await createVault(page)
    await look("empty")
    await importRecording(page, toneRecording(join(folder(t), "call.wav"), fresh.transcript.turns, fresh.durationSec))
    await look("import")
    await page.getByRole("link", { name: "Settings" }).click()
    await page.getByRole("heading", { name: "Backup" }).waitFor()
    await page.getByText("Change passphrase").first().click()
    await page.getByText("Restore from a backup").click()
    await look("settings")
    assert.deepEqual(found, [])
  })
})

test("a review can be worked with the keyboard alone, and focus can always be seen", async (t) => {
  const { page } = await profile(t)
  await openDemo(page)
  await page.keyboard.press("/")
  assert.equal(await page.evaluate(() => document.activeElement?.id), "search")
  await page.keyboard.type("r-007")
  assert.equal(await page.getByRole("row").count(), 2)
  await page.keyboard.press("Tab")
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), "A")
  await page.keyboard.press("Enter")
  await page.getByRole("tab", { name: /^Flags/ }).waitFor()
  await page.getByRole("tab", { name: /^Flags/ }).focus()
  await page.keyboard.press("ArrowRight")
  await page.locator("#tab-raw[aria-selected=true]").waitFor()
  assert.equal(await page.evaluate(() => document.activeElement?.id), "tab-raw", "focus follows the tab")
  await page.keyboard.press("ArrowLeft")
  await page.locator("#tab-flags[aria-selected=true]").waitFor()
  const hidden = []
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press("Tab")
    const at = await page.evaluate(() => { const el = document.activeElement; const s = el && getComputedStyle(el); return el && el !== document.body ? { name: (el.getAttribute("aria-label") || el.textContent || el.id).trim().slice(0, 40), seen: s.outlineStyle !== "none" && parseFloat(s.outlineWidth) >= 2 } : null })
    if (at && !at.seen) hidden.push(at.name)
  }
  assert.deepEqual(hidden, [])
})
