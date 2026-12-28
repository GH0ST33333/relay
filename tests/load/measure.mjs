// The budgets in §2.2, measured in a real browser with 500 calls in the vault. Exits with 1 if one is missed.
import { button, chromium, click, closeBrowser, ORIGIN, PASS } from "../e2e/helpers.mjs"

const context = await (await chromium()).newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" })
const page = await context.newPage()
const cdp = await context.newCDPSession(page)
await cdp.send("Performance.enable")
const metrics = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]))
const results = []
const check = (what, value, unit, budget) => results.push({ what, measured: `${value} ${unit}`, budget: budget === null ? "none set" : `${budget} ${unit}`, ok: budget === null || value <= budget ? "yes" : "NO" })

await page.goto(ORIGIN)
await click(page, "Restore a backup instead")
await page.getByLabel("Backup file").setInputFiles(".cache/load.relay")
await page.getByLabel("Passphrase it was made with").fill(PASS)
await click(page, "Restore")
await button(page, "Unlock").waitFor({ timeout: 60_000 })
await page.reload()
await page.getByLabel("Passphrase", { exact: true }).fill(PASS)

/** From the click to the frame that shows the new page, timed inside the page itself. The middle of five tries. */
const once = (act, seen) => page.evaluate(async ([act, seen]) => {
  const start = performance.now()
  if (act.startsWith("#/")) location.hash = act
  else document.querySelector(act).click()
  while (!document.querySelector(seen)) await new Promise((r) => requestAnimationFrame(r))
  await new Promise((r) => requestAnimationFrame(() => setTimeout(r)))
  return performance.now() - start
}, [act, seen])
async function typical(act, seen, away, awaySeen) {
  const times = []
  for (let i = 0; i < 5; i++) {
    times.push(await once(act, seen))
    await once(away, awaySeen)
  }
  return Math.round(times.sort((a, b) => a - b)[2])
}

check("Unlock, with the deliberate key stretching", Math.round(await once(".lock button[type=submit]", "#search")), "ms", null)
const rows = await page.getByRole("row").count() - 1
await once("#/learners", "#search-learners")
check(`List of ${rows} calls`, await typical("#/calls", "#search", "#/learners", "#search-learners"), "ms", 200)
await once("#/calls", "#search")
const long = await page.locator("tr", { hasText: "Will run out of time" }).first().locator("a").getAttribute("href")
check("Open a call of 130 lines", await typical(long, ".call__head", "#/calls", "#search"), "ms", 300)
await cdp.send("HeapProfiler.collectGarbage")
const before = await metrics()
check("Memory while unlocked and idle", Number((before.JSHeapUsedSize / 1_048_576).toFixed(1)), "MB", 80)
await page.waitForTimeout(20_000)
check("Relay's own work in 20 idle seconds", Number((((await metrics()).ScriptDuration - before.ScriptDuration) * 1000).toFixed(1)), "ms", 0)
await closeBrowser()
console.table(results)
process.exit(results.every((r) => r.ok === "yes") ? 0 : 1)
