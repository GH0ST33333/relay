/**
 * India time, whatever zone the device is in. India has one fixed offset and no daylight saving, so plain
 * arithmetic is exact and needs no time-zone data.
 */
const IST_OFFSET_MS = 330 * 60_000
export const DAY_MS = 86_400_000

export type IstParts = { year: number; month: number; day: number; hour: number; minute: number; second: number; weekday: number }

const pad = (n: number, width = 2) => String(n).padStart(width, "0")

/** Days since 1970-01-01, counted at Indian midnight. */
export const istDayNumber = (ms: number) => Math.floor((ms + IST_OFFSET_MS) / DAY_MS)

export function istParts(ms: number): IstParts {
  const d = new Date(ms + IST_OFFSET_MS)
  return {
    year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(),
    hour: d.getUTCHours(), minute: d.getUTCMinutes(), second: d.getUTCSeconds(), weekday: d.getUTCDay(),
  }
}

/** Milliseconds for a wall-clock time in India. Overflowing days or hours roll over. */
export function fromIst(year: number, month: number, day: number, hour = 0, minute = 0, second = 0): number {
  return Date.UTC(year, month - 1, day, hour, minute, second) - IST_OFFSET_MS
}

export function toIstIso(ms: number): string {
  const p = istParts(ms)
  return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}+05:30`
}

/** "2026-12-28" */
export const istDay = (ms: number) => toIstIso(ms).slice(0, 10)

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]

/** "Mon 28 Dec, 6:00 pm" */
export function showDateTime(iso: string | null): string {
  if (!iso) return "No date"
  const p = istParts(Date.parse(iso))
  return `${showDay(iso)}, ${p.hour % 12 || 12}:${pad(p.minute)} ${p.hour < 12 ? "am" : "pm"}`
}

/** "Mon 28 Dec" */
/** When something is due. A promise for a day has no hour, so none is shown: resolveDue() stores those as 23:59. */
export const showDue = (iso: string) => (/T23:59/.test(iso) ? showDay(iso) : showDateTime(iso))

export function showDay(iso: string): string {
  const p = istParts(Date.parse(iso))
  return `${WEEKDAYS[p.weekday]} ${p.day} ${MONTHS[p.month - 1]}`
}

/** 394000 → "06:34"; an hour or more → "1:06:34" */
export function showClock(ms: number | null): string {
  if (ms === null) return "--:--"
  const total = Math.round(ms / 1000)
  const h = Math.floor(total / 3600)
  const rest = `${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`
  return h ? `${h}:${rest}` : rest
}

/** "06:34", "6:34", "1:06:34" or "06:34.5" → milliseconds, or null. */
export function parseClock(text: string): number | null {
  const m = /^\s*(?:(\d{1,2}):)?(\d{1,3}):(\d{2})(?:[.,](\d{1,3}))?\s*$/.exec(text)
  if (!m) return null
  const [, h, min, sec, frac] = m
  if (Number(sec) > 59 || (h && Number(min) > 59)) return null
  return (Number(h ?? 0) * 3600 + Number(min) * 60 + Number(sec)) * 1000 + Number((frac ?? "0").padEnd(3, "0"))
}

/** 545 → "9 min 5 s" */
export function showDuration(sec: number | null): string {
  if (sec === null) return "Unknown length"
  const total = Math.round(sec)
  const min = Math.floor(total / 60)
  return min ? `${min} min${total % 60 ? ` ${total % 60} s` : ""}` : `${total} s`
}
