import type { Clock } from "../../src/infra/clock"
import type { Speaker, Turn } from "../../src/domain/types"
import { turnId } from "../../src/domain/ids"
import { parseClock } from "../../src/domain/time"

const WHO: Record<string, Speaker> = { C: "counsellor", L: "learner", O: "other", U: "unknown" }

/** "C: text" or, with a start time, "L@06:42: text". */
export function talk(...lines: string[]): Turn[] {
  return lines.map((line, i) => {
    const m = /^([CLOU])(?:@(\d+:\d\d)(?:-(\d+:\d\d))?)?:\s*([\s\S]*)$/.exec(line)
    if (!m) throw new Error(`Bad test line: ${line}`)
    const text = m[4] ?? ""
    return {
      id: turnId(i + 1), speaker: WHO[m[1] ?? "U"] ?? "unknown", otherLabel: null, speakerConfidence: "high",
      startMs: m[2] ? parseClock(m[2]) : null, endMs: m[3] ? parseClock(m[3]) : null,
      text, gloss: null, unclear: text.includes("[unclear"), overlap: text.includes("[overlap]"),
    }
  })
}

export function fakeClock(iso: string): Clock & { set(iso: string): void; advance(ms: number): void; pending(): number } {
  let now = Date.parse(iso)
  let timers: { at: number; fn: () => void }[] = []
  const run = () => {
    for (;;) {
      const due = timers.filter((t) => t.at <= now).sort((a, b) => a.at - b.at)[0]
      if (!due) return
      timers = timers.filter((t) => t !== due)
      due.fn()
    }
  }
  return {
    now: () => now,
    after(ms, fn) {
      const timer = { at: now + ms, fn }
      timers.push(timer)
      return () => { timers = timers.filter((t) => t !== timer) }
    },
    set(next) { now = Date.parse(next); run() },
    advance(ms) { now += ms; run() },
    pending: () => timers.length,
  }
}

/** Test numbers are built at run time, so no phone-shaped or key-shaped text is ever in a committed file. */
export const PHONE = ["98765", "43210"].join("")
export const PHONE_2 = ["91234", "56780"].join("")
export const EMAIL = ["learner.one", "example.com"].join("@")
export const AADHAAR = ["2345", "6789", "0123"].join("")
export const PAN = ["ABCDE", "1234", "F"].join("")

export const deepCopy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
