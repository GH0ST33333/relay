// One fresh fictional call, in a real vault, through the same clicks and the same checks a real call takes (§16.2.10).
import { after, test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import {
  bodyText, button, click, closeBrowser, copyMessage, createVault, folder, fresh, freshAnswer, identity, importRecording, lock, openCall, PASS, paste, PHONE, profile, shot, steps, tab, toast, toneRecording, unlock, wrapped,
} from "./helpers.mjs"

after(closeBrowser)

test("a fresh call: import, copy, paste, repair, correct, plan, lock, back up, restore", async (t) => {
  const dir = folder(t)
  const { page, context } = await profile(t)
  const step = steps(t)
  const file = toneRecording(join(dir, `call_${PHONE}_20261222_130500.wav`), fresh.transcript.turns, fresh.durationSec)

  await step("setting up needs both consent ticks and a long enough passphrase", async () => {
    await shot(page, "01-setup")
    const create = button(page, "Create vault")
    await page.getByLabel("Passphrase", { exact: true }).fill("too short")
    await page.getByLabel("Passphrase again").fill("too short")
    await page.getByLabel(/I'm allowed/).check()
    await page.getByLabel(/Learners are told/).check()
    assert(await create.isDisabled())
    await page.getByLabel(/Learners are told/).uncheck()
    await page.getByLabel("Passphrase", { exact: true }).fill(PASS)
    await page.getByLabel("Passphrase again").fill(PASS)
    assert(await create.isDisabled())
    await createVault(page)
    await shot(page, "02-empty")
  })

  await step("importing reads the time and the number from the file name, and says what it will do", async () => {
    await importRecording(page, file)
    assert.equal(await page.getByLabel(/When the call started/).inputValue(), "2026-12-22T13:05")
    const text = await bodyText(page)
    assert.match(text, /4 min 48 s/)
    assert.match(text, /Nobody has the number in the file name, which ends in 4321/)
    await shot(page, "03-import")
    await click(page, "Import")
    await page.getByRole("heading", { name: "R-001" }).waitFor()
    await shot(page, "04-exchange")
  })

  let message = ""
  await step("the message has no file name and no number in it, and copying it is what sends anything", async () => {
    message = await copyMessage(page)
    assert(message.startsWith("RELAY PACKET pkt_"))
    assert(!message.includes(PHONE) && !message.includes(".wav"))
    await button(page, "Copy again").waitFor()
  })

  await step("another call's answer is refused, and nothing changes", async () => {
    const other = { ...identity(message), callId: "cal_0maeaaaaaaaaaaaaaaaa", packetId: "pkt_0maeaaaaaaaaaaaaaaaa" }
    await paste(page, { ...other, transcript: fresh.transcript, review: fresh.review })
    await page.getByRole("heading", { name: "Not accepted" }).waitFor()
    assert.match(await page.getByRole("alert").innerText(), /different (call|message)/)
    assert.equal(await page.getByRole("tab").count(), 0)
    await shot(page, "05-wrong-call")
  })

  await step("the right answer is accepted, and the invented quote is thrown out by name", async () => {
    await paste(page, wrapped(freshAnswer(message)))
    await page.getByRole("heading", { name: /^Accepted with \d+ fixes$/ }).waitFor()
    await page.getByText("What was changed or thrown out").click()
    const report = await page.locator(".result").innerText()
    assert.match(report, /"Aaj hi form bhar dete hain" was quoted from 04:06, but 04:06 says "Toh aap kab tak/)
    assert.doesNotMatch(report, /\bt0\d\d\b/, "times, not Relay's own codes")
    assert.doesNotMatch(report, /True anchor/, "the EMI came without the total, so that miss counts")
    assert.match(report, /3 lakh/)
    await shot(page, "06-accepted-with-fixes")
  })

  await step("one repair puts that rating right and leaves the rest alone", async () => {
    await click(page, "Copy repair message")
    await toast(page, "Paste it into the same Gemini chat")
    const repair = await page.evaluate(() => navigator.clipboard.readText())
    assert.match(repair, /repair for stage review/)
    assert.match(repair, /B\.advance/)
    const { packetId, callId } = identity(message)
    await paste(page, { packetId, callId, step: "review", ...fresh.repair })
    await page.getByRole("heading", { name: /^Accepted/ }).waitFor()
    await tab(page, "Scores")
    const row = page.locator(".ratings > li", { hasText: "Advance vs continuation" })
    assert.match(await row.innerText(), /4 of 4/)
    await click(page.locator("#main"), "Dismiss")
  })

  await step("scores wait for the hard flag, and the numbers add up", async () => {
    await click(page, "Speakers are right")
    await toast(page, "Speakers confirmed")
    const board = await page.locator(".board").innerText()
    assert.match(board, /Flag to decide/)
    assert.match(board, /Call\s*\n?–/)
    await shot(page, "07-review")
  })

  await step("attach the recording, listen to the line behind the flag, then decide", async () => {
    await tab(page, "Check")
    await page.getByLabel("Attach the recording to listen").setInputFiles(toneRecording(join(dir, "other.wav"), fresh.transcript.turns, 20, 1))
    await toast(page, "That's a different file")
    await page.getByLabel("Attach the recording to listen").setInputFiles(file)
    const first = page.locator(".cards > li").first()
    assert.match(await first.innerText(), /seats limited hain/)
    await click(first, "Play")
    await page.waitForTimeout(400)
    assert.equal(await page.locator(".toast--bad").count(), 0)
    await shot(page, "08-check")
    await click(first, "Words are right")
    await toast(page, "Marked as listened to")
    await tab(page, "Flags")
    const flag = page.locator(".cards > li").first()
    assert.match(await flag.innerText(), /Needs your decision/)
    await click(flag, "It was a breach")
    await page.locator(".board", { hasText: "Flagged" }).waitFor()
    await shot(page, "09-flag-confirmed")
  })

  await step("a wrong speaker takes the advice with it; putting it back brings the advice back", async () => {
    await tab(page, "Scores")
    const before = await page.locator(".ratings").allInnerTexts()
    const flip = async (to) => {
      await page.locator("#turn-t022").hover()
      await page.locator("#turn-t022").getByRole("button", { name: /Fix/ }).click()
      await page.getByLabel("Speaker", { exact: true }).selectOption(to)
      await click(page.locator("#turn-t022"), "Save")
      await page.locator(".turn--editing").waitFor({ state: "detached" })
    }
    await flip("counsellor")
    await page.getByText("You corrected a line this review relied on").waitFor()
    // The move is still there, but nobody but me answered it, so it can't count for more than 2 (§9.3).
    assert.match(await page.locator(".ratings > li", { hasText: "Learner-voiced plan" }).innerText(), /2 of 4/)
    await shot(page, "10-role-changed")
    await flip("learner")
    await page.getByText("You corrected a line this review relied on").waitFor({ state: "detached" })
    assert.deepEqual(await page.locator(".ratings").allInnerTexts(), before)
  })

  await step("strategy is one more message, text only, in a fresh chat", async () => {
    await tab(page, "Strategist")
    await click(page, "Add strategy")
    await page.getByLabel("Paste Gemini's answer here").waitFor()
    await shot(page, "11-strategy-message")
    const ask = await copyMessage(page)
    assert.match(ask, /fresh chat, text only/)
    assert(!ask.includes(PHONE))
    await paste(page, { ...identity(ask), ...fresh.strategy })
    await page.getByRole("heading", { name: "Accepted" }).waitFor()
    await click(page.locator("#main"), "Dismiss")
    await tab(page, "Strategist")
    assert.match(await page.locator("#tab-panel").innerText(), /Kya bola unhone\?/)
    await shot(page, "12-strategy")
  })

  await step("the brief leads with what they asked, what I owe and what to say", async () => {
    await page.locator("h1").getByRole("link", { name: "R-001" }).click()
    const brief = await page.getByRole("region", { name: "Before you call" }).innerText()
    for (const line of [/online degree maanegi/, /eligibility rule and syllabus/i, /Ask HR, then message you\s+Was due Wed 23 Dec, 6:00 pm/, /Kya bola unhone\?/, /Agar HR haan bol de/]) assert.match(brief, line)
    await shot(page, "13-learner")
  })

  await step("a correction survives lock and reload, and a locked page holds no words from the call", async () => {
    await openCall(page, "R-001")
    await page.locator("#turn-t018").hover()
    await page.locator("#turn-t018").getByRole("button", { name: /Fix/ }).click()
    await page.getByLabel("Words", { exact: true }).fill("Team lead ne bola tha ki online degree count nahi hoti hai.")
    // Straight from Save to Lock, without waiting: the save must still make it.
    await click(page.locator("#turn-t018"), "Save")
    await lock(page)
    const locked = await page.evaluate(() => document.documentElement.outerHTML)
    for (const word of ["Team lead", "R-001", "eligibility", "Kshitij", "seats limited"]) assert(!locked.includes(word), word)
    assert.match(page.url(), /#\/call\/cal_[0-9a-z]+$/, "the address holds Relay's own random ID and nothing else")
    await page.reload()
    await unlock(page, "not the passphrase")
    await page.getByText("Wrong passphrase.").waitFor()
    await unlock(page)
    await openCall(page, "R-001")
    assert.match(await page.locator("#turn-t018").innerText(), /count nahi hoti hai\./)
    assert.match(await page.locator(".transcript__head").innerText(), /revision 4/)
  })

  await step("nothing readable is on disk", async () => {
    const disk = await page.evaluate(async () => {
      const db = await new Promise((ok) => { const r = indexedDB.open("relay-vault"); r.onsuccess = () => ok(r.result) })
      const out = []
      for (const store of db.objectStoreNames) {
        const rows = await new Promise((ok) => { const r = db.transaction(store).objectStore(store).getAll(); r.onsuccess = () => ok(r.result) })
        for (const row of rows) out.push(JSON.stringify(row, (_k, v) => (v instanceof ArrayBuffer ? new TextDecoder("latin1").decode(v) : ArrayBuffer.isView(v) ? new TextDecoder("latin1").decode(v) : v)))
      }
      db.close()
      return { rows: out.length, text: out.join("\n") }
    })
    assert(disk.rows > 50)
    for (const word of [PHONE, PHONE.slice(-4), "Team lead", "1,05,000", "R-001", "Developer banna", ".wav"]) assert(!disk.text.includes(word), word)
  })

  let backup = ""
  await step("export a backup, and restore it in a clean profile", async () => {
    await page.getByRole("link", { name: "Settings" }).click()
    const download = page.waitForEvent("download")
    await click(page, "Back up now")
    const saved = await download
    assert.match(saved.suggestedFilename(), /^relay-\d{4}-\d\d-\d\d\.relay$/)
    backup = join(dir, saved.suggestedFilename())
    await saved.saveAs(backup)
    assert(!readFileSync(backup).toString("latin1").includes("Team lead"))
    await shot(page, "14-settings")

    const { page: clean } = await profile(t)
    await click(clean, "Restore a backup instead")
    await clean.getByLabel("Backup file").setInputFiles(backup)
    await clean.getByLabel("Passphrase it was made with").fill("not the passphrase")
    await click(clean, "Restore")
    await clean.getByText(/Wrong passphrase for this backup/).waitFor()
    await clean.getByLabel("Passphrase it was made with").fill(PASS)
    await click(clean, "Restore")
    await button(clean, "Unlock").waitFor()
    await unlock(clean)
    const table = async (p) => { await p.getByRole("link", { name: "Calls", exact: true }).click(); return p.getByRole("table").innerText() }
    assert.equal(await table(clean), await table(page))
    await openCall(clean, "R-001")
    assert.match(await clean.locator("#turn-t018").innerText(), /count nahi hoti hai\./)
    await shot(clean, "15-restored")
  })

  await step("a damaged backup is refused and the vault is untouched", async () => {
    const bytes = readFileSync(backup)
    bytes[bytes.length - 200] ^= 1
    const damaged = join(dir, "damaged.relay")
    writeFileSync(damaged, bytes)
    await page.getByRole("link", { name: "Settings" }).click()
    await page.getByText("Restore from a backup").click()
    for (const mode of ["merge", "replace"]) {
      await page.getByLabel("Backup file").setInputFiles(damaged)
      await page.getByLabel("Passphrase it was made with").fill(PASS)
      await page.getByLabel("What to do").selectOption(mode)
      await click(page, "Restore")
      await page.getByRole("dialog").getByRole("button", { name: mode === "merge" ? "Merge" : "Replace" }).click()
      await toast(page, "damaged or incomplete. Nothing was changed.")
      if (mode === "merge") await shot(page, "16-damaged-backup")
    }
    await openCall(page, "R-001")
    assert.match(await page.locator("#turn-t018").innerText(), /count nahi hoti hai\./)
  })

  await step("a second tab reads until it takes over, and locking one locks both", async () => {
    const second = await context.newPage()
    await second.goto(page.url())
    await unlock(second)
    await second.getByText("Relay is open in another tab").waitFor()
    assert.equal(await button(second, "Speakers are right").count(), 0)
    await click(second, "Take over here")
    await page.getByText("Relay is open in another tab").waitFor()
    await click(second, "Lock")
    await button(page, "Unlock").waitFor()
    await second.close()
  })

  await step("don't contact: no lines, no plan, no reminders", async () => {
    await unlock(page)
    await page.getByRole("link", { name: "Learners" }).click()
    await page.getByRole("link", { name: "R-001" }).click()
    await page.getByText("Details, privacy and contact").click()
    await page.getByLabel("Contact").selectOption("opt_out")
    await page.getByRole("heading", { name: "Don't contact" }).waitFor()
    const text = await bodyText(page)
    for (const line of [/Kya bola unhone/, /Agar HR haan/]) assert.doesNotMatch(text, line)
    await openCall(page, "R-001")
    await tab(page, "Strategist")
    assert.doesNotMatch(await page.locator("#tab-panel").innerText(), /Kya bola unhone/)
    await shot(page, "17-blocked")
  })

  await step("deleting the call shows what goes, then it's gone", async () => {
    await page.locator("summary", { hasText: "More" }).click()
    await click(page, "Delete call")
    const dialog = page.getByRole("dialog")
    assert.match(await dialog.innerText(), /1 reviews?/)
    await shot(page, "18-delete")
    await click(dialog, "Delete")
    await page.getByText("No calls yet.").waitFor()
  })
})
