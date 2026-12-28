import { MIN_PASSPHRASE } from "../infra/crypto"
import { put } from "../infra/db"
import { DEFAULT_BUDGET_WORDS } from "../domain/memory/budget"
import { SCHEMA_VERSION, type ConsentTick, type Settings } from "../domain/types"
import type { Ctx } from "./context"

/** §2.6. If any of these sentences changes, the old tick no longer counts and Relay asks again. */
export const CONSENTS = [
  { key: "gemini_app", text: "I'm allowed to review these recordings with Gemini, using the Gemini app on my work account." },
  { key: "recording_notice", text: "Learners are told calls are recorded." },
] as const

export const missingConsents = (settings: Pick<Settings, "consent">) => CONSENTS.filter((c) => !settings.consent.some((t) => t.key === c.key && t.text === c.text))
export const tick = (at: string): ConsentTick[] => CONSENTS.map((c) => ({ ...c, at }))

/** Goes up when the same answer from Gemini is worked out differently, so older vaults are brought up to date once. */
export const REVIEW_RULES = 2

/** What a vault has until something is saved. `reviewRules` starts at the first version's, because that version didn't save it. */
export function defaultSettings(now: string, more: Partial<Settings> = {}): Settings {
  return {
    id: "app", autoLockMinutes: 15, repairRounds: 1, trustConfidentSpeakers: false, showCallScore: true, defaultMode: "review", memoryBudgetWords: DEFAULT_BUDGET_WORDS, activeRubric: "",
    consent: [], browserProfile: "", origin: "", lastBackupAt: null, geminiModel: "", reviewRules: 1, createdAt: now, updatedAt: now, schemaVersion: SCHEMA_VERSION, ...more,
  }
}

export async function loadSettings(ctx: Ctx): Promise<Settings> {
  return { ...defaultSettings(ctx.now()), ...(await ctx.db.get<Settings>("settings", "app")) }
}

export function saveSettings(ctx: Ctx, change: Partial<Omit<Settings, "id">>): Promise<Settings> {
  return ctx.exclusive(async () => {
    const next = { ...(await loadSettings(ctx)), ...change, updatedAt: ctx.now() }
    await ctx.write([put("settings", next)])
    return next
  })
}

/** A hint, not a rule. Length is what matters; everything else only helps a little (§4.1). */
export function passphraseHint(text: string): { ok: boolean; level: "short" | "fair" | "good" | "strong"; hint: string } {
  const length = [...text].length
  if (length < MIN_PASSPHRASE) return { ok: false, level: "short", hint: `At least ${MIN_PASSPHRASE} characters. ${MIN_PASSPHRASE - length} to go.` }
  const variety = new Set([...text.toLowerCase()]).size
  const words = text.trim().split(/\s+/).length
  if (variety < 6) return { ok: true, level: "fair", hint: "Long enough, but very repetitive. Four or five unrelated words are stronger." }
  if (length >= 24 || words >= 5) return { ok: true, level: "strong", hint: "Strong. Write it down somewhere safe: nobody can reset it." }
  if (length >= 16 || words >= 4) return { ok: true, level: "good", hint: "Good. Write it down somewhere safe: nobody can reset it." }
  return { ok: true, level: "fair", hint: "Fair. Four or five unrelated words are stronger and easier to remember." }
}

export const BACKUP_EVERY_DAYS = 7
export const backupDue = (settings: Pick<Settings, "lastBackupAt" | "createdAt">, now: number) =>
  now - Date.parse(settings.lastBackupAt ?? settings.createdAt) >= BACKUP_EVERY_DAYS * 86_400_000
