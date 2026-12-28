/** The versioned prompt files (§6.3). A test ties each version to its exact text, so wording can't change silently. */
import repairFile from "./prompts/repair.v1.md"
import reviewerFile from "./prompts/reviewer.v5.md"
import strategistFile from "./prompts/strategist.v3.md"
import transcribeFile from "./prompts/transcribe.v1.md"

export type Prompt = { version: string; step: string; createdAt: string; changes: string; body: string }

export function parsePrompt(file: string): Prompt {
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*?)\n*$/.exec(file)
  if (!m) throw new Error("A prompt file needs a front-matter block")
  const meta = Object.fromEntries((m[1] ?? "").split("\n").map((line) => {
    const at = line.indexOf(":")
    return [line.slice(0, at).trim(), line.slice(at + 1).trim()]
  }))
  const { version, step, createdAt, changes } = meta
  if (!version || !step || !createdAt || changes === undefined) throw new Error("A prompt file is missing part of its front matter")
  return { version, step, createdAt, changes, body: m[2] ?? "" }
}

export const PROMPTS = {
  transcribe: parsePrompt(transcribeFile),
  review: parsePrompt(reviewerFile),
  strategy: parsePrompt(strategistFile),
  repair: parsePrompt(repairFile),
}

export const slotsIn = (body: string) => new Set([...body.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1] ?? ""))

/** Fills every slot exactly once. A missing or unknown slot is a bug, so it throws instead of sending half a prompt. */
export function fill(body: string, values: Record<string, string>): string {
  const slots = slotsIn(body)
  const missing = [...slots].filter((s) => !(s in values))
  const unknown = Object.keys(values).filter((v) => !slots.has(v))
  if (missing.length || unknown.length) throw new Error(`Prompt slots don't match. Missing: ${missing.join(", ") || "none"}. Unknown: ${unknown.join(", ") || "none"}.`)
  return body.replace(/\{\{(\w+)\}\}/g, (_, slot: string) => values[slot] ?? "")
}

/** The numbered rules alone, for the slot in Review mode. */
export function transcriptionRules(): string {
  const m = /Rules:\n([\s\S]*?)\n\nReturn only one JSON object/.exec(PROMPTS.transcribe.body)
  if (!m?.[1]) throw new Error("transcribe.v1 no longer has the rules block that Review mode embeds")
  return m[1]
}
