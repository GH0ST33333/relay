/** Reads a date and a phone number out of a recording's file name (§10.1). A guess to confirm, never a fact. */
import { fromIst, toIstIso } from "./time"

export type FileHints = { startedAt: string | null; phone: string | null }

const DATES: { re: RegExp; order: "ymd" | "dmy" }[] = [
  { re: /(?<!\d)(20\d{2})[-_. ]?(0[1-9]|1[0-2])[-_. ]?(0[1-9]|[12]\d|3[01])(?!\d{3})/, order: "ymd" },
  { re: /(?<!\d)(0[1-9]|[12]\d|3[01])[-_. ]?(0[1-9]|1[0-2])[-_. ]?(20\d{2})(?!\d)/, order: "dmy" },
]
/** Right after the date: "_164512", "-16-45", " 16:45:12". */
const TIME = /^(?:[-_. T]*)([01]\d|2[0-3])[-_.:]?([0-5]\d)(?:[-_.:]?([0-5]\d))?(?!\d)/

export function readFileName(name: string): FileHints {
  const base = name.replace(/\.[A-Za-z0-9]{2,5}$/, "")
  const phone = /(?<!\d)(?:\+?91[-_ ]?|0)?([6-9]\d{9})(?!\d)/.exec(base)?.[1] ?? null
  // Some phone numbers contain a run of digits that looks like a date, so take the number out first.
  const rest = phone ? base.replace(phone, "x") : base
  // "14-12-2026 0905" also contains "2026 09 05", so the date that starts first wins.
  const found = DATES.flatMap(({ re, order }) => {
    const m = re.exec(rest)
    return m ? [{ m, order }] : []
  }).sort((a, b) => a.m.index - b.m.index)[0]
  if (found) {
    const { m, order } = found
    const [y, mo, d] = order === "ymd" ? [m[1], m[2], m[3]] : [m[3], m[2], m[1]]
    const t = TIME.exec(rest.slice(m.index + m[0].length))
    const ms = fromIst(Number(y), Number(mo), Number(d), Number(t?.[1] ?? 12), Number(t?.[2] ?? 0), Number(t?.[3] ?? 0))
    return { startedAt: toIstIso(ms), phone }
  }
  return { startedAt: null, phone }
}

/** §4.3: the last ten digits, however the number was typed. null if there aren't ten. */
export function normalisePhone(text: string): string | null {
  const digits = text.replace(/\D/g, "")
  return digits.length >= 10 ? digits.slice(-10) : null
}
