/**
 * A JSON reader for text pasted from a chat window. It accepts exactly the slips §6.7 lists (trailing commas, smart
 * quotes around keys, an answer that was cut off) and nothing else. When the text stops early it keeps every complete
 * item and says where it stopped, so the rest can be asked for and joined on.
 *
 * An item of an outermost list (one turn, one rating) is all or nothing: half a turn is worse than no turn.
 */
export type PartialJson = {
  value: unknown
  complete: boolean
  /** Position just after the value, when complete. */
  end: number
  /** Position after the last thing that was kept. New text is joined on here. */
  resumeAt: number
  /** Whether the text before resumeAt needs a comma before more can follow. */
  needsComma: boolean
  /** Where the missing part begins, e.g. ["transcript", "turns", 56] or ["review", "purpose"]. */
  stoppedAt: (string | number)[]
  repairs: string[]
  /** Set when the text is broken in a way that isn't a cut-off. */
  error: { message: string; at: number } | null
}

/** Thrown when the text runs out. Whoever is reading a container that can be kept catches it. */
class CutOff extends Error {}
class Broken extends Error {
  constructor(message: string, readonly at: number) {
    super(message)
  }
}

const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", '"': '"', "\\": "\\", "/": "/" }

export function readPartialJson(text: string, from = 0): PartialJson {
  let i = from
  let cut = false
  let lists = 0
  const path: (string | number)[] = []
  const repairs = new Set<string>()
  let boundary = { at: from, comma: false, path: [] as (string | number)[] }

  /** Marks a point the answer can be continued from. Inside an item of a list there is none. */
  const mark = (comma: boolean, next: string | number | null) => {
    boundary = { at: i, comma, path: next === null ? [...path] : [...path, next] }
  }
  const peek = () => {
    while (i < text.length && /\s/.test(text.charAt(i))) i++
    if (i >= text.length) throw new CutOff()
    return text.charAt(i)
  }

  function readString(close: string): string {
    let out = ""
    i++
    for (;;) {
      if (i >= text.length) throw new CutOff()
      const c = text.charAt(i)
      if (c === close) {
        i++
        return out
      }
      if (c !== "\\") {
        // Chat windows can wrap a long string onto a new line, so a raw line break is kept as text.
        out += c
        i++
        continue
      }
      const escape = text.charAt(i + 1)
      if (!escape) throw new CutOff()
      if (escape === "u") {
        const hex = text.slice(i + 2, i + 6)
        if (hex.length < 4) throw new CutOff()
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new Broken("Bad \\u escape", i)
        out += String.fromCharCode(parseInt(hex, 16))
        i += 6
        continue
      }
      const mapped = ESCAPES[escape]
      if (mapped === undefined) throw new Broken(`Unknown escape \\${escape}`, i)
      out += mapped
      i += 2
    }
  }

  function readValue(): unknown {
    const c = peek()
    if (c === "{") return readObject()
    if (c === "[") return readArray()
    if (c === '"') return readString('"')
    const word = /^(?:true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(i, i + 40))?.[0]
    if (word) {
      // "12" at the very end of a cut-off answer could have been "123".
      if (i + word.length >= text.length) throw new CutOff()
      i += word.length
      return JSON.parse(word)
    }
    if (/^(?:tru?|t|fals?|fa?|nul?|n|-)$/.test(text.slice(i))) throw new CutOff()
    throw new Broken(`Expected a value, found "${text.slice(i, i + 12)}"`, i)
  }

  function skipComma(close: string) {
    i++
    if (peek() === close) repairs.add("removed a trailing comma")
  }

  function readObject(): unknown {
    const out: Record<string, unknown> = {}
    const keep = lists === 0
    i++
    if (keep) mark(false, null)
    try {
      for (;;) {
        const c = peek()
        if (c === "}") {
          i++
          return out
        }
        if (c === ",") {
          skipComma("}")
          continue
        }
        if (c !== '"' && c !== "“" && c !== "”") throw new Broken(`Expected a key, found "${text.slice(i, i + 12)}"`, i)
        if (c !== '"') repairs.add("straightened quotes around a key")
        const key = readString(c === '"' ? '"' : "”")
        if (peek() !== ":") throw new Broken(`Expected ":" after "${key}"`, i)
        i++
        path.push(key)
        if (keep) boundary.path = [...path]
        const value = readValue()
        path.pop()
        if (value !== undefined) out[key] = value
        if (cut) return out
        if (keep) mark(true, null)
      }
    } catch (error) {
      if (!(error instanceof CutOff) || !keep) throw error
      cut = true
      return out
    }
  }

  function readArray(): unknown {
    const out: unknown[] = []
    const keep = lists === 0
    i++
    lists++
    if (keep) mark(false, 0)
    try {
      for (;;) {
        const c = peek()
        if (c === "]") {
          i++
          lists--
          return out
        }
        if (c === ",") {
          skipComma("]")
          continue
        }
        out.push(readValue())
        if (keep) mark(true, out.length)
      }
    } catch (error) {
      if (!(error instanceof CutOff) || !keep) throw error
      cut = true
      lists--
      return out
    }
  }

  const done = (value: unknown, complete: boolean, error: PartialJson["error"]): PartialJson => ({
    value, complete, end: i, resumeAt: boundary.at, needsComma: boundary.comma, stoppedAt: complete ? [] : boundary.path, repairs: [...repairs], error,
  })
  try {
    const value = readValue()
    return done(value, !cut, null)
  } catch (error) {
    if (error instanceof CutOff) return done(undefined, false, null)
    if (error instanceof Broken) return done(undefined, false, { message: error.message, at: error.at })
    throw error
  }
}
