/** Record and turn IDs. Randomness and time come in as arguments so this stays pure and testable. */
import { istDayNumber } from "./time"

export const ID_PREFIX = {
  learner: "lrn", call: "cal", transcript: "trn", review: "rev", finding: "fnd", question: "qst", promise: "prm",
  hypothesis: "hyp", plan: "pln", meeting: "mtg", outcome: "out", correction: "cor", lesson: "les", playbook: "pbk",
  batch: "bat", job: "job", packet: "pkt", audio: "aud", waveform: "wav", audit: "adt", check: "chk",
  practice: "prc", experiment: "exp", recalibration: "rcl", reference: "ref",
  flag: "flg", moment: "mom", vault: "vlt",
} as const
export type IdKind = keyof typeof ID_PREFIX

/** Crockford base32: no I, L, O or U, so an ID read aloud or retyped stays unambiguous. */
const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz"
export const RANDOM_BYTES = 10

function base32(value: number, length: number): string {
  let out = ""
  for (let i = 0; i < length; i++) {
    out = ALPHABET[value % 32] + out
    value = Math.floor(value / 32)
  }
  return out
}

function bytesToBase32(bytes: Uint8Array): string {
  let out = ""
  let bits = 0
  let acc = 0
  for (const byte of bytes) {
    acc = (acc << 8) | byte
    bits += 8
    while (bits >= 5) {
      bits -= 5
      out += ALPHABET[(acc >> bits) & 31]
    }
    acc &= (1 << bits) - 1
  }
  return out
}

/**
 * Sortable by day, plus 80 random bits. A normal time-based ID carries the millisecond, and IDs stay readable
 * while the vault is locked, so this one carries only the day (§4.2 allows no more than that).
 */
export function makeId(kind: IdKind, nowMs: number, random: Uint8Array): string {
  if (random.length !== RANDOM_BYTES) throw new Error(`An ID needs ${RANDOM_BYTES} random bytes`)
  return `${ID_PREFIX[kind]}_${base32(istDayNumber(nowMs), 4)}${bytesToBase32(random)}`
}

/**
 * The same input always gives the same ID. Learner records are rebuilt from reviews, and this is how my edits
 * find their record again afterwards. Not a security function: inputs are Relay's own random IDs.
 */
export function derivedId(kind: IdKind, ...parts: string[]): string {
  const text = parts.join("|")
  return `${ID_PREFIX[kind]}_d${[0x9e3779b1, 0x5f356495, 0x2545f491].map((seed) => base32(hash32(text, seed), 6)).join("")}`
}

function hash32(text: string, seed: number): number {
  let h = seed ^ text.length
  for (let i = 0; i < text.length; i++) {
    h = Math.imul(h ^ text.charCodeAt(i), 0x5bd1e995)
    h ^= h >>> 15
  }
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  return (h ^ (h >>> 16)) >>> 0
}

export const turnId = (n: number) => `t${String(n).padStart(3, "0")}`
export const turnNumber = (id: string) => Number(/^t(\d+)$/.exec(id)?.[1] ?? NaN)

/** The short name shown in lists, e.g. "R-042". */
export const aliasFor = (n: number) => `R-${String(n).padStart(3, "0")}`
