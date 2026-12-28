// Bundles tests/unit/*.test.ts and runs them with Node's built-in runner. No test framework dependency.
// Usage: npm test            all files
//        npm test -- score   only files whose name contains "score"
import { build } from "esbuild"
import { spawnSync } from "node:child_process"
import { mkdirSync, readdirSync, rmSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { defines } from "./build.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const filter = process.argv.slice(2).filter((a) => !a.startsWith("-"))
const out = join(root, ".cache", "tests")

const entries = readdirSync(join(root, "tests/unit"))
  .filter((name) => name.endsWith(".test.ts"))
  .filter((name) => !filter.length || filter.some((f) => name.includes(f)))
if (!entries.length) {
  console.error("No matching test files.")
  process.exit(1)
}

rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })
await build({
  absWorkingDir: root,
  entryPoints: entries.map((name) => `tests/unit/${name}`),
  outdir: out,
  outExtension: { ".js": ".mjs" },
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  packages: "external",
  sourcemap: "inline",
  loader: { ".md": "text", ".json": "json" },
  define: defines,
  logLevel: "warning",
})

// Node reads the zone at start-up. A US zone here proves nothing depends on the device's own time zone.
const env = { ...process.env, TZ: "America/New_York" }
const run = spawnSync(
  process.execPath,
  ["--enable-source-maps", "--test", "--test-reporter=spec", ...entries.map((n) => join(out, n.replace(/\.ts$/, ".mjs")))],
  { stdio: "inherit", env, cwd: root },
)
process.exit(run.status ?? 1)
