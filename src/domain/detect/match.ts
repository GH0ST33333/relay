/** Turns plain phrases into patterns that respect word boundaries in Roman and Devanagari text. */

/** JavaScript's own \b only knows A-Z, so it would split Devanagari words. */
const EDGE_L = "(?<![\\p{L}\\p{M}\\p{N}])"
const EDGE_R = "(?![\\p{L}\\p{M}\\p{N}])"
/** Between two words of a phrase: spaces, commas, dashes or trailing dots, but not the end of a sentence. */
const GAP = "(?:[\\s,…-]|\\.{2,})+"

/** Spellings Gemini mixes freely. Used for finding candidates only; quote matching has its own shorter list. */
const SPELLINGS: Record<string, string[]> = {
  hai: ["hai", "he", "h", "है"],
  hain: ["hain", "hai", "हैं"],
  hoon: ["hoon", "hun", "hu", "hoo", "हूँ", "हूं"],
  nahi: ["nahi", "nahin", "nai", "nhi", "nahee", "नहीं", "नही"],
  kya: ["kya", "kyaa", "क्या"],
  haan: ["haan", "haa", "han", "ha", "हाँ", "हां"],
  ji: ["ji", "jee", "जी"],
  theek: ["theek", "thik", "teek", "ठीक"],
  achha: ["achha", "accha", "acha", "अच्छा"],
  kar: ["kar", "kr", "कर"],
  mein: ["mein", "me", "main", "mai", "में"],
  main: ["main", "mai", "mein", "मैं"],
  mujhe: ["mujhe", "mujhko", "mereko", "मुझे"],
  aap: ["aap", "ap", "आप"],
  aapka: ["aapka", "apka", "आपका"],
  aapki: ["aapki", "apki", "आपकी"],
  aapko: ["aapko", "apko", "आपको"],
  toh: ["toh", "to", "तो"],
  aaj: ["aaj", "aj", "आज"],
  kal: ["kal", "कल"],
  abhi: ["abhi", "अभी"],
  baad: ["baad", "bad", "बाद"],
  mat: ["mat", "मत"],
  sirf: ["sirf", "bas", "सिर्फ", "सिर्फ़"],
  dunga: ["dunga", "doonga", "dungi", "doongi", "दूंगा", "दूँगा", "दूंगी"],
  karunga: ["karunga", "karoonga", "karungi", "करूंगा", "करूँगा", "करूंगी"],
  lunga: ["lunga", "loonga", "lungi", "लूंगा", "लूँगा", "लूंगी"],
  kyunki: ["kyunki", "kyuki", "kyonki", "क्योंकि"],
  mehenga: ["mehenga", "mehnga", "mahenga", "mehngi", "mehengi", "महंगा", "महँगा"],
  zaroori: ["zaroori", "zaruri", "jaruri", "jaroori", "ज़रूरी", "जरूरी"],
  ghar: ["ghar", "घर"],
  pe: ["pe", "par", "pr", "पे", "पर"],
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

function word(token: string): string {
  const spellings = SPELLINGS[token.toLowerCase()]
  return spellings ? `(?:${spellings.map(escape).join("|")})` : escape(token)
}

/** "theek hai" → a pattern source that also matches "thik he" and "ठीक है". */
export const phraseSource = (phrase: string) => phrase.trim().split(/\s+/).map(word).join(GAP)

/** Longest first, so "haan ji" wins over "haan". */
export function phrases(list: readonly string[], flags = "giu"): RegExp {
  const sources = [...list].sort((a, b) => b.length - a.length).map(phraseSource)
  return new RegExp(`${EDGE_L}(?:${sources.join("|")})${EDGE_R}`, flags)
}

/** A hand-written pattern with the same boundaries. Write words with `w("nahi")` to get their spellings. */
export const pattern = (source: string, flags = "giu") => new RegExp(`${EDGE_L}(?:${source})${EDGE_R}`, flags)
export const w = phraseSource
/** Up to `n` other words in between. */
export const within = (n: number) => `(?:[^\\p{L}\\p{M}\\p{N}]+[\\p{L}\\p{M}\\p{N}']+){0,${n}}[^\\p{L}\\p{M}\\p{N}]+`

export type Hit = { start: number; end: number; text: string }

export function hits(re: RegExp, text: string): Hit[] {
  const global = re.global ? re : new RegExp(re.source, `${re.flags}g`)
  return [...text.matchAll(global)].map((m) => ({ start: m.index, end: m.index + m[0].length, text: m[0] }))
}

export function firstHit(re: RegExp, text: string): Hit | null {
  return hits(re, text)[0] ?? null
}

/** `RegExp.test` on a global pattern remembers where it stopped; this doesn't. */
export const has = (re: RegExp, text: string) => firstHit(re, text) !== null

/** Words, lowercased, without punctuation or [markers]. "can't" stays one word: "cant". */
export function tokens(text: string): string[] {
  return stripMarkers(text).normalize("NFKC").toLowerCase().replace(/(?<=\p{L})['’](?=\p{L})/gu, "").match(/[\p{L}\p{M}\p{N}]+/gu) ?? []
}

/** Removes [pause 3s], [laughs], [unclear number] and the like. */
export const stripMarkers = (text: string) => text.replace(/\[[^\]\n]{0,40}\]/g, " ")

export const wordCount = (text: string) => tokens(text).length
