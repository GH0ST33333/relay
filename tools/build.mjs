// Builds dist/relay.js and dist/relay.css. `--check` rebuilds in memory and fails if dist/ is out of date.
// dist/ is committed because GitHub Pages serves the branch as it is and your Mac then needs no build step.
import { build } from "esbuild"
import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs"
import { gzipSync } from "node:zlib"
import { dirname, join, relative } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))

function files(dir) {
  return readdirSync(join(root, dir))
    .flatMap((name) => {
      const path = join(dir, name)
      return statSync(join(root, path)).isDirectory() ? files(path) : [path]
    })
    .sort()
}

/** Version plus a short hash of everything that goes into the bundle, so two builds can be told apart. */
export function buildId() {
  const hash = createHash("sha256")
  for (const path of ["src", "rubric", "samples"].flatMap(files)) {
    hash.update(relative(root, join(root, path)).replaceAll("\\", "/")).update("\0")
    hash.update(readFileSync(join(root, path))).update("\0")
  }
  return `${pkg.version}+${hash.digest("hex").slice(0, 8)}`
}

export const defines = {
  __RELAY_BUILD__: JSON.stringify(buildId()),
  __RELAY_VAULT_ORIGIN__: JSON.stringify(pkg.config.vaultOrigin),
}

async function main() {
  const result = await build({
    absWorkingDir: root,
    entryPoints: { relay: "src/ui/app.ts", "relay-css": "src/ui/styles/relay.css" },
    outdir: "dist",
    bundle: true,
    format: "esm",
    target: ["chrome120", "firefox121", "safari17"],
    minify: true,
    legalComments: "none",
    loader: { ".md": "text", ".json": "json" },
    define: defines,
    write: false,
    logLevel: "warning",
  })

  const outputs = result.outputFiles.map((file) => ({
    path: join(root, "dist", file.path.endsWith(".css") ? "relay.css" : "relay.js"),
    bytes: Buffer.from(file.contents),
  }))

  if (process.argv.includes("--check")) {
    const stale = outputs.filter(({ path, bytes }) => {
      try {
        return !readFileSync(path).equals(bytes)
      } catch {
        return true
      }
    })
    if (stale.length) {
      console.error(`dist/ is out of date (${stale.map((o) => relative(root, o.path)).join(", ")}). Run: npm run build`)
      process.exit(1)
    }
    console.log("dist/ matches the source.")
  } else {
    mkdirSync(join(root, "dist"), { recursive: true })
    for (const { path, bytes } of outputs) writeFileSync(path, bytes)
  }

  let total = 0
  for (const { path, bytes } of outputs) {
    const gz = gzipSync(bytes).length
    total += gz
    console.log(`${relative(root, path)}  ${(bytes.length / 1024).toFixed(1)} KB, ${(gz / 1024).toFixed(1)} KB gzipped`)
  }
  console.log(`First load ${(total / 1024).toFixed(1)} KB gzipped of a 300 KB budget. Build ${buildId()}`)
  if (total > 300 * 1024) {
    console.error("Over the first-load budget.")
    process.exit(1)
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main()
