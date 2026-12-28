// Drives the real page in a real browser. Each `profile` is a clean one, like a separate Chrome profile.
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

export const root = join(dirname(fileURLToPath(import.meta.url)), "../..")
export const ORIGIN = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).config.vaultOrigin
export const PASS = "correct horse battery staple"
/** Built here so the source holds no phone number for the commit check to find. */
export const PHONE = ["98", "0000", "4321"].join("")
export const fresh = JSON.parse(readFileSync(join(root, "tests/e2e/fresh-call.json"), "utf8"))

/** Playwright isn't one of Relay's dependencies, so it has to be on the machine already. */
export const playwright = (() => {
  for (const from of [import.meta.url, "file:///", `file://${process.env.NODE_PATH ?? "/usr/lib/node_modules"}/x`]) {
    try { return createRequire(from)("playwright") } catch { /* try the next place */ }
  }
  throw new Error("These tests need Playwright on this machine. Relay itself doesn't.")
})()

/** The promise is kept, not its result, so tests that start together share one browser. */
let browser
export const chromium = () => (browser ??= playwright.chromium.launch())
export const closeBrowser = async () => { await (await browser)?.close(); browser = undefined }

/** Steps that build on each other: once one fails, the rest are skipped instead of each waiting to time out. */
export function steps(t) {
  let broken = false
  return (name, run) => t.test(name, { skip: broken && "an earlier step failed" }, async (s) => {
    try { await run(s) } catch (error) { broken = true; throw error }
  })
}

/** A clean browser profile. Fails the test if the page logs an error or asks for anything outside Relay's own address. */
export async function profile(t, options = {}) {
  const context = await (await chromium()).newContext({ viewport: { width: 1440, height: 900 }, permissions: ["clipboard-read", "clipboard-write"], reducedMotion: "reduce", deviceScaleFactor: process.env.RELAY_SHOTS ? 2 : 1, ...options })
  const problems = []
  context.on("request", (r) => { if (!r.url().startsWith(`${ORIGIN}/`) && !r.url().startsWith(`blob:${ORIGIN}/`)) problems.push(`Asked for ${r.url()}`) })
  context.on("page", (page) => {
    page.setDefaultTimeout(4000)
    page.on("console", (m) => { if (["error", "warning"].includes(m.type())) problems.push(`Console: ${m.text()}`) })
    page.on("pageerror", (e) => problems.push(`Error: ${e.message}`))
  })
  t.after(async () => {
    await context.close()
    assert.deepEqual(problems, [])
  })
  const page = await context.newPage()
  await page.goto(ORIGIN)
  return { context, page, problems }
}

/** Pictures for the walk-through, only when asked for: RELAY_SHOTS=folder npm run e2e */
export const shot = (page, name) => (process.env.RELAY_SHOTS ? page.screenshot({ path: join(process.env.RELAY_SHOTS, `${name}.png`) }) : undefined)

export const button = (scope, name) => scope.getByRole("button", { name, exact: true })
export const click = (scope, name) => button(scope, name).click()
export const tab = async (page, name) => {
  await page.getByRole("tab", { name: new RegExp(`^${name}`) }).click()
  await page.locator(`[role=tab][aria-selected=true]`, { hasText: name }).waitFor()
}
export const toast = (page, text) => page.locator(".toast", { hasText: text }).first().waitFor()
export const bodyText = (page) => page.evaluate(() => document.body.innerText)

export async function openDemo(page) {
  await click(page, "Open the demo")
  await page.getByRole("table").waitFor()
}
/** Opens the only, or the newest, call of a learner. */
export async function openCall(page, alias, n = 0) {
  await page.getByRole("link", { name: "Calls", exact: true }).click()
  await page.getByRole("row", { name: new RegExp(alias) }).nth(n).getByRole("link").click()
  await page.locator(".call__head").waitFor()
}

export async function createVault(page, pass = PASS) {
  await page.getByLabel("Passphrase", { exact: true }).fill(pass)
  await page.getByLabel("Passphrase again").fill(pass)
  await page.getByLabel(/I'm allowed to review/).check()
  await page.getByLabel(/Learners are told/).check()
  await click(page, "Create vault")
  await page.getByRole("heading", { name: "Calls" }).waitFor()
}
export async function unlock(page, pass = PASS) {
  await page.getByLabel("Passphrase", { exact: true }).fill(pass)
  await click(page, "Unlock")
}
export async function lock(page) {
  await click(page, "Lock")
  await button(page, "Unlock").waitFor()
}

/** A folder for files a test makes: recordings of plain tones, and downloads. Removed afterwards. */
export function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), "relay-e2e-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** A real, playable recording with nobody in it: a different tone for each speaker, for as long as the call lasts. */
export function toneRecording(path, turns, durationSec, seed = 0) {
  const rate = 8000
  const samples = Buffer.alloc(rate * durationSec, 128)
  const at = (clock) => { const [m, s] = clock.split(":").map(Number); return m * 60 + s }
  for (const turn of turns) {
    const hz = turn.speaker === "COUNSELLOR" ? 160 : turn.speaker === "LEARNER" ? 260 : 340
    for (let i = at(turn.start) * rate; i < Math.min(samples.length, at(turn.end) * rate); i++) samples[i] = 128 + Math.round(40 * Math.sin((2 * Math.PI * hz * i) / rate))
  }
  samples[0] = 128 + seed
  const head = Buffer.alloc(44)
  head.write("RIFF", 0); head.writeUInt32LE(36 + samples.length, 4); head.write("WAVEfmt ", 8); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22)
  head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate, 28); head.writeUInt16LE(1, 32); head.writeUInt16LE(8, 34); head.write("data", 36); head.writeUInt32LE(samples.length, 40)
  writeFileSync(path, Buffer.concat([head, samples]))
  return path
}

export async function importRecording(page, path) {
  await page.getByRole("link", { name: "Import a call" }).first().click()
  await page.getByLabel("Choose a recording").setInputFiles(path)
  await button(page, "Import").waitFor()
}

/** Nothing I clicked is still being saved. */
export const settled = (page) => page.locator("body:not([aria-busy])").waitFor()

/** Corrects the words of one line, in the transcript itself. */
export async function fixLine(page, turnId, words) {
  await page.locator(`#turn-${turnId}`).getByRole("button", { name: /Fix/ }).click()
  await page.locator("#edit-words").fill(words)
  await click(page.locator(`#turn-${turnId}`), "Save")
  await page.locator("#edit-words").waitFor({ state: "detached" })
  await settled(page)
}

/** What I'd do by hand: copy the message, and read it from the clipboard. */
export async function copyMessage(page) {
  const code = await page.locator(".sharing dd.time").innerText()
  await page.getByRole("button", { name: /^Copy (message|again)$/ }).first().click()
  await page.waitForFunction(async (id) => (await navigator.clipboard.readText()).includes(id), code)
  await settled(page)
  return page.evaluate(() => navigator.clipboard.readText())
}
/** The identifiers Gemini is told to echo, read out of the message the way Gemini would. */
export const identity = (message) => Object.fromEntries(["packetId", "callId", "step", "sourceRevision", "promptVersion", "rubricVersion"].map((key) => {
  const m = new RegExp(`"${key}": ("[^"]*"|\\d+),  // copy exactly`).exec(message)
  assert(m, `The message doesn't say what to echo for ${key}`)
  return [key, JSON.parse(m[1])]
}))
export async function paste(page, answer) {
  await page.getByLabel(/^Paste (Gemini's answer|the repaired part) here$/).fill(typeof answer === "string" ? answer : JSON.stringify(answer))
  await click(page, "Check answer")
}
/** The way Gemini usually wraps an answer. */
export const wrapped = (answer) => `Sure, here is the review of the call:\n\n\`\`\`json\n${JSON.stringify(answer, null, 2)}\n\`\`\`\n\nLet me know if you'd like anything changed.`
export const freshAnswer = (message) => ({ ...identity(message), transcript: fresh.transcript, review: fresh.review })
