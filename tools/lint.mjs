// Project rules that a general linter wouldn't know. tsc covers types and unused code.
import { readFileSync, readdirSync, statSync } from "node:fs"
import { dirname, join, normalize, relative } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")

function files(dir) {
  return readdirSync(join(root, dir)).flatMap((name) => {
    const path = join(dir, name)
    return statSync(join(root, path)).isDirectory() ? files(path) : [path]
  })
}

/** §3.1: lower layers never import higher ones, and ui/ never reaches into infra/. */
const mayImport = {
  domain: ["domain"],
  infra: ["domain", "infra"],
  services: ["domain", "infra", "services"],
  ui: ["domain", "services", "ui"],
}

const banned = [
  // Anything that renders strings as HTML, or runs strings as code.
  { re: /\b(innerHTML|outerHTML|insertAdjacentHTML|createContextualFragment|srcdoc)\b|document\.write|\beval\(|new Function\b/, why: "renders or runs a string; build DOM nodes instead" },
  // Phase 1 has no networking code at all. Phase 3 will allow it in infra/gemini.ts only.
  { re: /\bfetch\(|\bXMLHttpRequest\b|\bWebSocket\b|\bEventSource\b|\bsendBeacon\b|\bimportScripts\b|\bserviceWorker\b|\bWebTransport\b|\bRTCPeerConnection\b/, why: "networking code is not allowed in Phase 1" },
  { re: /\blocalStorage\b|\bsessionStorage\b|document\.cookie/, why: "only the encrypted vault may keep data" },
  { re: /\bconsole\.\w+/, why: "learner text could end up in the console" },
  { re: /\bsetInterval\(/, why: "no polling (§2.2)" },
  { re: /@ts-(ignore|nocheck|expect-error)/, why: "fix the type instead" },
  // The SVG namespace looks like an address but nothing is ever fetched from it.
  { re: /https?:\/\/(?!localhost|www\.w3\.org\/2000\/svg)/, why: "no remote addresses in the app" },
]

const clockRule = { re: /\bDate\.now\(\)|\bnew Date\(\s*\)|\bperformance\.now\(\)/, why: "use the injectable clock (infra/clock.ts)" }
const domainRule = {
  re: /\b(window|document|navigator|indexedDB|crypto|caches|Audio|Blob|File|URL)\s*[.(]|\bMath\.random\b/,
  why: "domain/ is pure: no browser APIs and no randomness",
}

const problems = []
const report = (file, line, text) => problems.push(`${file}:${line}  ${text}`)

for (const file of files("src")) {
  if (!/\.(ts|css)$/.test(file)) continue
  const layer = file.split("/")[1]
  const lines = readFileSync(join(root, file), "utf8").split("\n")
  lines.forEach((raw, i) => {
    const line = raw.replace(/^\s*(\/\/|\*|\/\*).*/, "")
    for (const rule of banned) if (rule.re.test(line)) report(file, i + 1, rule.why)
    if (!file.endsWith(".ts")) return
    if (file !== "src/infra/clock.ts" && clockRule.re.test(line)) report(file, i + 1, clockRule.why)
    if (layer === "domain" && domainRule.re.test(line)) report(file, i + 1, domainRule.why)
    const spec = /\bfrom\s+"([^"]+)"|\bimport\s+"([^"]+)"/.exec(line)
    const target = spec?.[1] ?? spec?.[2]
    if (!target || !mayImport[layer]) return
    if (!target.startsWith(".")) return report(file, i + 1, `runtime dependency "${target}" needs Kshitij's OK`)
    const to = relative(root, normalize(join(root, dirname(file), target))).split("/")
    if (to[0] === "src" && !mayImport[layer].includes(to[1])) report(file, i + 1, `${layer}/ must not import ${to[1]}/`)
  })
}

// Every fixture must say it is fictional.
for (const file of files("samples")) {
  if (file.endsWith(".json") && !/"label":\s*"SAMPLE"/.test(readFileSync(join(root, file), "utf8"))) report(file, 1, 'missing "label": "SAMPLE"')
}

if (problems.length) {
  console.error(problems.join("\n"))
  console.error(`\n${problems.length} lint problem(s).`)
  process.exit(1)
}
console.log("Lint clean: layers, no HTML strings, no networking, no plaintext storage, no polling.")
