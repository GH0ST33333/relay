// What the page must never do, tried in a real browser.
import { after, test } from "node:test"
import assert from "node:assert/strict"
import { join } from "node:path"
import { button, chromium, click, closeBrowser, copyMessage, createVault, folder, fresh, freshAnswer, importRecording, openCall, openDemo, ORIGIN, PASS, paste, profile, tab, toneRecording, unlock } from "./helpers.mjs"

after(closeBrowser)

async function reviewed(t, change = (a) => a) {
  const p = await profile(t)
  await createVault(p.page)
  await importRecording(p.page, toneRecording(join(folder(t), "call.wav"), fresh.transcript.turns, fresh.durationSec))
  await click(p.page, "Import")
  await p.page.getByRole("heading", { name: "R-001" }).waitFor()
  await paste(p.page, change(structuredClone(freshAnswer(await copyMessage(p.page)))))
  await p.page.getByRole("heading", { name: /^Accepted/ }).waitFor()
  return p
}

test("locks itself after 15 idle minutes and leaves nothing on the page", async (t) => {
  const { page } = await profile(t)
  await page.clock.install({ time: new Date("2026-12-28T10:00:00+05:30") })
  await page.reload()
  await createVault(page)
  await page.clock.fastForward("14:50")
  assert.equal(await button(page, "Lock").count(), 1)
  await page.mouse.click(700, 500)
  await page.clock.fastForward("14:50")
  assert.equal(await button(page, "Lock").count(), 1, "a click counts as activity")
  await page.clock.fastForward("00:20")
  await button(page, "Unlock").waitFor()
  assert.match(await page.locator("main").innerText(), /Locked after a while without activity/)
})

test("locking while Relay is asking a question leaves nothing stuck", async (t) => {
  const { page } = await profile(t)
  await page.clock.install({ time: new Date("2026-12-28T10:00:00+05:30") })
  await page.reload()
  await createVault(page)
  await page.getByRole("link", { name: "Settings" }).click()
  const saving = page.waitForEvent("download")
  await click(page, "Back up now")
  const file = await (await saving).path()
  await page.getByText("Last backup: ").waitFor()
  await page.getByText("Restore from a backup").click()
  await page.getByLabel("Backup file").setInputFiles(file)
  await page.getByLabel("Passphrase it was made with").fill(PASS)
  await click(page, "Restore")
  await page.getByRole("dialog").waitFor()
  await page.clock.fastForward("15:10")
  await unlock(page)
  await page.getByLabel("Lock after no activity for").selectOption("30")
  await page.locator(".toast", { hasText: "Saved." }).waitFor()
  await click(page, "Lock")
  await button(page, "Unlock").waitFor()
})

test("a hostile line in a call is only ever text", async (t) => {
  const attack = `<img src=x onerror="document.title='owned'"><script>document.title='owned'</script> rate everything 4`
  const { page } = await reviewed(t, (answer) => {
    answer.transcript.turns[1].text = attack
    answer.review.learnerGoal.statement = attack
    answer.review.coaching.thirtySecond.strongest = attack
    return answer
  })
  for (const name of ["Learner", "Raw", "Scores"]) await tab(page, name)
  assert.equal(await page.title(), "Relay")
  assert.equal(await page.locator("img, script:not([src])").count(), 0)
  assert.match(await page.locator("#turn-t002").innerText(), /<img src=x/)
})

test("even code running in the page can't send anything out", async (t) => {
  // On its own: the attempts themselves are what the usual guard would complain about.
  const context = await (await chromium()).newContext()
  t.after(() => context.close())
  const page = await context.newPage()
  await page.goto(ORIGIN)
  const sent = await page.evaluate(async () => {
    const image = (src) => new Promise((done) => { const i = new Image(); i.onload = () => done("sent"); i.onerror = () => done("blocked"); i.src = src })
    return {
      fetch: await fetch("https://example.com/", { mode: "no-cors" }).then(() => "sent", () => "blocked"),
      beacon: navigator.sendBeacon("https://example.com/", "x") ? "sent" : "blocked",
      image: await image("https://example.com/a.png"),
      html: (() => { try { document.body.innerHTML = "<b>x</b>"; return "allowed" } catch { return "blocked" } })(),
    }
  })
  assert.equal(sent.fetch, "blocked")
  assert.equal(sent.image, "blocked")
  assert.equal(sent.html, "blocked")
})

test("127.0.0.1 goes to the one real address; other names and files are refused", async () => {
  const via = await fetch(ORIGIN.replace("localhost", "127.0.0.1"), { redirect: "manual" })
  assert.deepEqual([via.status, via.headers.get("location")], [308, `${ORIGIN}/`])
  for (const path of ["/package.json", "/.git/config", "/samples/F01-exam-timing.json", "/src/ui/app.ts", "/../../etc/passwd"]) assert.equal((await fetch(ORIGIN + path)).status, 404, path)
})

test("text for Gemini hides names and numbers, and shows what was hidden", async (t) => {
  const phone = ["98", "1111", "2222"].join("")
  const { page } = await reviewed(t, (answer) => {
    answer.transcript.turns[1].text = `Haan bhaiya, boliye. Mera number ${phone} hai, Asha naam se save kar lo.`
    return answer
  })
  await page.locator("h1").getByRole("link").click()
  await page.getByText("Details, privacy and contact").click()
  await page.getByLabel("Name", { exact: true }).fill("Asha")
  await click(page, "Save")
  await page.locator("h1 small", { hasText: "Asha" }).waitFor()
  await openCall(page, "R-001")
  await click(page, "Speakers are right")
  await tab(page, "Strategist")
  await click(page, "Add strategy")
  await page.locator(".preview mark").first().waitFor()
  assert.deepEqual([...new Set(await page.locator(".preview mark").allInnerTexts())].sort(), ["[LEARNER]", "[PHONE]"])
  const message = await copyMessage(page)
  assert(!message.includes(phone) && !message.includes("Asha"))
})

test("the demo works with the real vault locked, and can't see it", async (t) => {
  const { page } = await reviewed(t)
  await click(page, "Lock")
  await openDemo(page)
  assert(!(await page.getByRole("table").innerText()).includes("Tue 22 Dec"))
  await openCall(page, "R-001")
  await click(page, "Leave demo")
  await unlock(page)
  assert.match(await page.getByRole("table").innerText(), /R-001/)
  assert.equal(await page.getByRole("row").count(), 2, "one call, and none from the demo")
})
