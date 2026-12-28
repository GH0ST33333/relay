// Runs tests/e2e in Chromium against the real local server, at the vault's real address.
// Usage: npm run e2e            all files, side by side
//        npm run e2e -- demo    only files whose name contains "demo"
// Needs Playwright on this machine. It isn't one of Relay's dependencies, so nothing is installed for it.
import { spawn, spawnSync } from "node:child_process"
import { readdirSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const { vaultOrigin } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).config
const filter = process.argv.slice(2).filter((a) => !a.startsWith("-"))
/** tools/load.mjs borrows this server for its own script. */
const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7)
const files = readdirSync(join(root, "tests/e2e")).filter((n) => n.endsWith(".test.mjs") && (!filter.length || filter.some((f) => n.includes(f))))
if (!only && !files.length) {
  console.error("No matching test files.")
  process.exit(1)
}

// The page under test must be this source, not an older build.
const built = spawnSync(process.execPath, ["tools/build.mjs", "--check"], { cwd: root, encoding: "utf8" })
if (built.status !== 0) {
  console.error(built.stderr.trim())
  process.exit(1)
}

const answers = async () => {
  try {
    const page = await fetch(`${vaultOrigin}/dist/relay.js`)
    return page.ok && Buffer.from(await page.arrayBuffer()).equals(readFileSync(join(root, "dist/relay.js"))) ? "ours" : "other"
  } catch {
    return "none"
  }
}
let server = null
const already = await answers()
if (already === "other") {
  console.error(`Something else is answering at ${vaultOrigin}. Stop it, then try again.`)
  process.exit(1)
}
if (already === "none") {
  server = spawn("python3", ["tools/serve.py"], { cwd: root, stdio: "ignore" })
  for (let i = 0; (await answers()) !== "ours"; i++) {
    if (i > 50) {
      server.kill()
      console.error("The local server didn't start.")
      process.exit(1)
    }
    await new Promise((r) => setTimeout(r, 100))
  }
}

const run = spawnSync(process.execPath, only ? [only] : ["--test", "--test-timeout=60000", "--test-reporter=spec", ...files.map((n) => join("tests/e2e", n))], { cwd: root, stdio: "inherit" })
server?.kill()
process.exit(run.status ?? 1)
