/** §7.1 check 2: turns Gemini's transcript into Relay's, and measures how much of the recording it really covers. */
import type { HeardReport, Language, Speaker, Transcript, Turn } from "../types"
import { turnId } from "../ids"
import { parseClock, showClock, showDuration } from "../time"
import { keywords, overlap } from "../detect/topics"
import { Reporter } from "./report"

export type TranscriptBody = {
  language: Language
  durationHeard: string
  limitations: string[]
  turns: { g: string; speaker: string; otherLabel: string | null; speakerConfidence: "high" | "medium" | "low"; start: string; end: string; text: string; gloss: string | null }[]
}

export type BuiltTranscript = Pick<Transcript, "language" | "turns" | "unclearCount" | "coverage" | "notes" | "heard" | "gMap">

const SPEAKERS: Record<string, Speaker> = { COUNSELLOR: "counsellor", LEARNER: "learner", OTHER: "other", UNKNOWN: "unknown" }

/** Gemini can skip a stretch and carry on, or stop early and still say it finished. Silence this long gets reported. */
const LONG_GAP_SEC = 20
/** Ringing and hold music come first in a dialer recording, so more silence is normal before the first words. */
const LONG_LEAD_IN_SEC = 60
/** Two people can start a second or two apart when they talk over each other. */
const OVERLAP_ALLOWANCE_MS = 2000

export function buildTranscript(body: TranscriptBody, audioSec: number | null, earlier: readonly Turn[] | null, report: Reporter): BuiltTranscript | null {
  const kept = body.turns.filter((t) => t.text.trim())
  if (kept.length < body.turns.length) report.fix("transcript.turns", "empty_turn", `Removed ${body.turns.length - kept.length} empty turn(s).`)
  if (!kept.length) {
    report.reject("transcript.turns", "no_turns", "The transcript has no turns, so there is nothing to review.")
    return null
  }

  const gMap: Record<string, string> = {}
  let lastStart = 0
  let outOfOrder = 0
  const turns = kept.map((t, i): Turn => {
    const id = turnId(i + 1)
    if (t.g in gMap) report.fix(`transcript.turns[${i}]`, "repeated_number", `Two turns are numbered ${t.g}. Quotes that cite it are matched to the first.`)
    else gMap[t.g] = id
    let startMs = parseClock(t.start)
    let endMs = parseClock(t.end)
    if (startMs === null || (endMs !== null && endMs < startMs) || startMs < lastStart - OVERLAP_ALLOWANCE_MS) {
      startMs = endMs = null
      outOfOrder++
    } else lastStart = startMs
    const text = t.text.normalize("NFC").trim()
    const speaker = SPEAKERS[t.speaker] ?? "unknown"
    return {
      id, speaker, otherLabel: speaker === "other" ? t.otherLabel?.trim() || null : null, speakerConfidence: t.speakerConfidence, startMs, endMs, text,
      gloss: t.gloss?.trim() || null, unclear: /\[unclear/i.test(text), overlap: /\[overlap/i.test(text),
    }
  })
  if (outOfOrder) report.fix("transcript.turns", "times_out_of_order", `${outOfOrder} turn(s) had impossible times. Those times were removed; the words were kept.`)

  const heard = measure(turns, parseClock(body.durationHeard), audioSec)
  // On a one-minute call, ten seconds of silence before the hang-up is 15% of the recording and hides nothing.
  const unheardSec = heard.ratio === null ? 0 : (1 - heard.ratio) * (audioSec ?? 0)
  const short = (below: number) => heard.ratio !== null && heard.ratio < below && unheardSec >= LONG_GAP_SEC
  const partial = short(0.8)
  if (heard.ratio !== null && (heard.lastSec ?? 0) > (audioSec ?? 0) * 1.1 + OVERLAP_ALLOWANCE_MS / 1000) {
    report.fix("transcript", "longer_than_audio", `The transcript runs to ${showDuration(heard.lastSec)}, but this recording is ${showDuration(audioSec)}. Check that you uploaded the right file.`)
  } else if (heard.ratio !== null && short(0.9)) {
    report.fix("transcript", "short_of_audio", `The transcript accounts for ${Math.round(heard.ratio * 100)}% of the recording (${showDuration(audioSec)}).${partial ? " Scores are off until the rest is transcribed." : ""}`)
  }
  for (const gap of heard.gaps) {
    const where = gap.afterTurnId ? `after ${gap.afterTurnId} (${showClock(turns.find((t) => t.id === gap.afterTurnId)?.endMs ?? null)})` : "before the first turn"
    report.fix("transcript.turns", "long_gap", `Nothing was transcribed for ${showDuration(gap.seconds)} ${where}. Listen there if it matters.`)
  }
  if (earlier && !sameCall(earlier, turns)) report.fix("transcript", "differs_from_earlier", "The opening and closing lines don't match this call's earlier transcript. Check that you uploaded the right file.")

  return { language: body.language, turns, unclearCount: turns.filter((t) => t.unclear).length, coverage: partial ? "partial" : "full", notes: body.limitations.map((n) => n.trim()).filter(Boolean), heard, gMap }
}

export function measure(turns: readonly Turn[], claimedMs: number | null, audioSec: number | null): HeardReport {
  const ends = turns.flatMap((t) => (t.endMs ?? t.startMs) !== null ? [(t.endMs ?? t.startMs) as number] : [])
  const lastSec = ends.length ? Math.max(...ends) / 1000 : null
  const gaps: HeardReport["gaps"] = []
  let reached = 0
  let before: Turn | null = null
  for (const t of turns) {
    if (t.startMs === null) continue
    const seconds = Math.round((t.startMs - reached) / 1000)
    if (!before && seconds >= LONG_LEAD_IN_SEC) gaps.push({ afterTurnId: null, seconds })
    if (before && before.endMs !== null && seconds >= LONG_GAP_SEC) gaps.push({ afterTurnId: before.id, seconds })
    reached = Math.max(reached, t.endMs ?? t.startMs)
    before = t
  }
  const missing = gaps.reduce((sum, g) => sum + g.seconds, 0)
  return {
    lastSec, claimedSec: claimedMs === null ? null : claimedMs / 1000, audioSec,
    ratio: audioSec && lastSec !== null ? Math.max(0, lastSec - missing) / audioSec : null, gaps,
  }
}

/** §6.2: for a re-review, the first and last lines should be about the same things as before. */
function sameCall(a: readonly Turn[], b: readonly Turn[]): boolean {
  const ends = (list: readonly Turn[]) => {
    const said = list.filter((t) => !t.unclear && keywords(t.text).length >= 2)
    return [...said.slice(0, 3), ...said.slice(-3)].flatMap((t) => keywords(t.text))
  }
  const [x, y] = [ends(a), ends(b)]
  return !x.length || !y.length || overlap(x, y) >= 0.3
}
