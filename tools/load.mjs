// Checks the speed and memory budgets (§2.2) with 500 fictional calls. Takes about three minutes, most of it making them.
// Usage: npm run load              uses the vault made last time, if the code hasn't changed since
//        npm run load -- --fresh   makes it again
import { build } from "esbuild"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { buildId, defines } from "./build.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const at = (name) => join(root, ".cache", name)
const run = (args) => spawnSync(process.execPath, args, { cwd: root, stdio: "inherit" }).status ?? 1
const madeFor = existsSync(at("load.relay")) && existsSync(at("load.build")) ? readFileSync(at("load.build"), "utf8") : null

if (madeFor !== buildId() || process.argv.includes("--fresh")) {
  mkdirSync(join(root, ".cache"), { recursive: true })
  console.log("Making 500 fictional calls…")
  await build({
    absWorkingDir: root, entryPoints: ["tests/load/make-vault.ts"], outfile: at("make-vault.mjs"), bundle: true, format: "esm", platform: "node", target: "node22", packages: "external",
    loader: { ".md": "text", ".json": "json" }, define: defines, logLevel: "warning",
  })
  const made = run([at("make-vault.mjs")])
  if (made) process.exit(made)
  writeFileSync(at("load.build"), buildId())
}
process.exit(run(["tools/e2e.mjs", "--only=tests/load/measure.mjs"]))
