// The other ways an exchange with Gemini can go (§6.1, §6.2).
import { after, test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { button, click, closeBrowser, copyMessage, createVault, folder, fresh, freshAnswer, identity, importRecording, lock, openCall, openDemo, paste, profile, shot, tab, toast, toneRecording, unlock } from "./helpers.mjs"

after(closeBrowser)

async function imported(t, calls = 1) {
  const p = await profile(t)
  const dir = folder(t)
  await createVault(p.page)
  for (let i = 1; i <= calls; i++) {
    await importRecording(p.page, toneRecording(join(dir, `call-${i}.wav`), fresh.transcript.turns, fresh.durationSec, i))
    await click(p.page, "Import")
    await p.page.getByRole("heading", { name: `R-00${i}` }).waitFor()
  }
  return p.page
}
const accepted = (page) => page.getByRole("heading", { name: /^Accepted/ }).waitFor()

test("a cut-off answer waits for its second part, even after locking and reloading", async (t) => {
  const page = await imported(t)
  const answer = JSON.stringify(freshAnswer(await copyMessage(page)))
  const cut = answer.indexOf('"g19"') + 40
  await paste(page, answer.slice(0, cut))
  await page.getByRole("heading", { name: "The answer was cut off" }).waitFor()
  await shot(page, "31-cut-off")
  await lock(page)
  await page.reload()
  await unlock(page)
  await page.getByRole("heading", { name: "The answer was cut off" }).waitFor()
  const ask = await page.locator(".result .preview").innerText()
  assert.match(ask, /Continue the same JSON from turn g19/)
  // Gemini carries on from the turn it was asked for.
  const rest = { transcript: { turns: fresh.transcript.turns.slice(18) }, review: fresh.review }
  await paste(page, { ...identity(await copyText(page)), ...rest })
  await accepted(page)
  assert.equal(await page.locator(".turn").count(), 24)
})
const copyText = (page) => page.evaluate(() => navigator.clipboard.readText())

test("transcribe first: check the words, then the review is text only", async (t) => {
  const page = await imported(t)
  await page.getByRole("button", { name: /^Transcribe first/ }).click()
  await page.getByRole("heading", { name: "Transcribe one call" }).waitFor()
  const first = await copyMessage(page)
  assert(!first.includes("RUBRIC"), "a transcript only")
  const heard = structuredClone(fresh.transcript)
  heard.turns[17].text = "Team lead ne bola tha online degree count hoti."
  await paste(page, { ...identity(first), ...heard })
  await page.getByText("Check the speakers and any wrong words on the left first").waitFor()
  assert.equal(await page.getByLabel("Paste Gemini's answer here").count(), 0, "no review before the speakers are checked")
  await shot(page, "32-transcript-first")
  await page.locator("#turn-t018").hover()
  await page.locator("#turn-t018").getByRole("button", { name: /Fix/ }).click()
  await page.getByLabel("Words", { exact: true }).fill(fresh.transcript.turns[17].text)
  await click(page.locator("#turn-t018"), "Save")
  await click(page, "Speakers are right")
  await page.getByRole("heading", { name: "Review a transcript you've checked" }).waitFor()
  const second = await copyMessage(page)
  assert.match(second, /TEXT MODE[\s\S]*Kshitij has checked the speakers/)
  assert.match(second, /g18 \[03:19\] LEARNER: Team lead ne bola tha online degree count nahi hoti\./)
  await paste(page, { ...identity(second), review: fresh.review })
  await accepted(page)
  await tab(page, "Raw")
  assert.match(await page.locator("#tab-panel").innerText(), /Transcript\s+Revision 2/)
})

test("if Gemini's box is too small, the message goes as a file, and holds nothing from the call", async (t) => {
  const page = await imported(t)
  const message = await copyMessage(page)
  await page.getByText("If the end is missing").click()
  const saving = page.waitForEvent("download")
  await click(page, "Save as a file")
  const file = await saving
  assert.match(file.suggestedFilename(), /^relay-message-[0-9a-z]{6}\.txt$/)
  assert.equal(readFileSync(await file.path(), "utf8"), message)
  await toast(page, "A one-line message is copied")
  assert.equal(await copyText(page), "Follow the instructions in the attached text file exactly. The recording is attached too.")
})

test("a half-typed fix survives everything else I click, and another tab saving", async (t) => {
  const page = await imported(t)
  await paste(page, freshAnswer(await copyMessage(page)))
  await accepted(page)
  await page.locator("#turn-t014").hover()
  await page.locator("#turn-t014").getByRole("button", { name: /Fix/ }).click()
  await page.getByLabel("Words", { exact: true }).fill("Umm... thoda zyada")
  await page.getByLabel("Speaker", { exact: true }).selectOption("other")
  await page.getByLabel("Who is it?").fill("friend")
  await tab(page, "Raw")
  await tab(page, "Scores")
  await click(page, "Speakers are right")
  await page.getByText("Check that the speaker labels are right").waitFor({ state: "detached" })
  assert.equal(await page.getByLabel("Words", { exact: true }).inputValue(), "Umm... thoda zyada")
  await click(page.locator("#turn-t014"), "Save")
  await page.locator(".turn--editing").waitFor({ state: "detached" })
  assert.match(await page.locator("#turn-t014").innerText(), /Friend[\s\S]*Umm\.\.\. thoda zyada/)
})

test("two calls: one waits at a time, and an answer to the other is named as such", async (t) => {
  const page = await imported(t, 2)
  const two = await copyMessage(page)
  await openCall(page, "R-001")
  const one = await copyMessage(page)
  await toast(page, "The other call is set aside")
  await paste(page, freshAnswer(two))
  await page.getByRole("heading", { name: "Not accepted" }).waitFor()
  assert.match(await page.getByRole("alert").innerText(), /R-002/)
  await paste(page, freshAnswer(one))
  await accepted(page)
  await openCall(page, "R-002")
  await paste(page, freshAnswer(two))
  await accepted(page)
})

test("wrong recording: one click takes the review back off", async (t) => {
  const page = await imported(t)
  await paste(page, freshAnswer(await copyMessage(page)))
  await accepted(page)
  await page.locator("summary", { hasText: "More" }).click()
  await click(page, "Wrong recording")
  await click(page.getByRole("dialog"), "Undo this review")
  await page.getByLabel("Paste Gemini's answer here").waitFor()
  assert.equal(await page.getByRole("tab").count(), 0)
  await page.getByRole("link", { name: "Calls", exact: true }).click()
  assert.match(await page.getByRole("row", { name: /R-001/ }).innerText(), /Send to Gemini/)
})

test("the model I type is remembered and saved with the review", async (t) => {
  const page = await imported(t)
  const message = await copyMessage(page)
  await page.getByLabel("Gemini model (optional)").fill("Test model 1")
  await paste(page, freshAnswer(message))
  await accepted(page)
  await tab(page, "Raw")
  assert.match(await page.locator("#tab-panel").innerText(), /Gemini model\s+Test model 1/)
  await tab(page, "Strategist")
  await click(page, "Add strategy")
  assert.equal(await page.getByLabel("Gemini model (optional)").inputValue(), "Test model 1")
})

test("in the demo, a text-only review and a strategy can go to the real Gemini and back", async (t) => {
  const { page } = await profile(t)
  await openDemo(page)
  await openCall(page, "R-002")
  await page.locator("summary", { hasText: "More" }).click()
  await click(page, "Review again")
  const review = await copyMessage(page)
  assert.match(review, /TEXT MODE/)
  await click(page, "Use the sample answer")
  await click(page, "Check answer")
  await accepted(page)
  await tab(page, "Strategist")
  await click(page, "Add strategy")
  assert.match(await copyMessage(page), /stage strategy/)
  assert.equal(await button(page, "Check answer").count(), 1)
})
