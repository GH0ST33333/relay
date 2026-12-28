/** What a line is about. Used to match questions, answers and hypotheses across turns and calls. */
import { FEAR_WORD, STOP_WORDS, SUSTAIN_TALK } from "./lexicon"
import { has, pattern, tokens, w } from "./match"

/** Most specific first: "exam ke time bhi shift swap karna padega?" is about exams, not time. */
export const TOPICS = {
  exam: "exams?|pariksha|paper|papers|datesheet|date\\s*sheet|proctored|exam\\w*|परीक्षा|एग्जाम",
  fees: "fees?|emis?|instal+ments?|kist|kisht|payments?|pais[ae]|paison|mehenga|mehnga|mahenga|mehngi|budget|kharch\\w*|price|cost|discount|scholarship|loan|refund|registration\\s+amount|फीस|फ़ीस|पैसे|पैसा|महंगा",
  validity: "valid|validity|value|ugc|deb|approved|approval|recogni[sz]\\w*|manyata|naac|genuine|equivalent|sarkari|govt|government|fake|मान्यता|वैल्यू",
  placement: "placements?|naukri|salary|package|hike|नौकरी|प्लेसमेंट",
  classes: "class|classes|lectures?|recorded|recordings?|live|lms|क्लास",
  family: "family|ghar|papa|mummy|wife|husband|parents|bhaiya|didi|परिवार|घर|पापा|मम्मी",
  documents: "documents?|marksheets?|aadhaa?r|certificate|migration|form|दस्तावेज",
  eligibility: "eligib\\w*|percentage|backlog|graduation|qualified|योग्यता",
  career: "promotion|growth|appraisal|career|switch|job|company|प्रमोशन|करियर",
  time: "time|shifts?|busy|rotate|rotating|weekends?|sunday|ghante|hours?|samay|समय|टाइम|शिफ्ट",
  course: "syllabus|subjects?|speciali[sz]ation|semesters?|course|कोर्स",
} as const
export type Topic = keyof typeof TOPICS
export const TOPIC_NAMES = Object.keys(TOPICS) as Topic[]

const TOPIC_RE = Object.fromEntries(TOPIC_NAMES.map((name) => [name, pattern(TOPICS[name])])) as Record<Topic, RegExp>

export const topicsIn = (text: string): Topic[] => TOPIC_NAMES.filter((name) => has(TOPIC_RE[name], text))
export const mentionsTopic = (text: string, topic: Topic) => has(TOPIC_RE[topic], text)

export const TOPIC_LABEL: Record<Topic, string> = {
  exam: "exams", fees: "fees", validity: "validity", placement: "placement", classes: "classes", time: "time",
  family: "family", documents: "documents", eligibility: "eligibility", course: "course content", career: "career",
}

const stem = (word: string) => (/^[a-z]{3,}s$/.test(word) && !word.endsWith("ss") ? word.replace(/(?<=ss)es$|s$/, "") : word)

/** Content words only: no stop words, no numbers, plurals folded. */
export function keywords(text: string): string[] {
  return [...new Set(tokens(text).filter((t) => t.length > 1 && !STOP_WORDS.has(t) && !/^\d+$/.test(t)).map(stem))]
}

/** Shared words ÷ the shorter list. "Haan, par exam ka kya?" has one content word, and it repeats a longer question. */
export function overlap(a: readonly string[], b: readonly string[]): number {
  if (!a.length || !b.length) return 0
  const other = new Set(b)
  return a.filter((t) => other.has(t)).length / Math.min(a.length, b.length)
}

export function jaccard(a: readonly string[], b: readonly string[]): number {
  const union = new Set([...a, ...b]).size
  const other = new Set(b)
  return union ? new Set(a.filter((t) => other.has(t))).size / union : 0
}

// ---------------------------------------------------------------- "X isn't the problem"

const NOT_A_PROBLEM = pattern([
  `(?:issue|problem|dikkat|tension|dar|chinta|doubt|mushkil|pareshani|दिक्कत|समस्या|डर|चिंता)\\s+(?:toh\\s+|bilkul\\s+|koi\\s+|wali\\s+baat\\s+)?${w("nahi")}`,
  `(?:koi|no)\\s+(?:issue|problem|dikkat|tension|dar|chinta|doubt)(?:\\s+(?:\\p{L}+\\s+)?${w("nahi")})?`,
  `${w("nahi")}\\s+(?:hai\\s+)?(?:koi\\s+)?(?:issue|problem|dikkat|tension)`,
].join("|"))
/** "Company accept karti hai": the learner says the worry is settled. */
const ACCEPTED = pattern("accept\\s+(?:kart[aie]|karegi|kar\\s+leg[ai])")
const SETTLED = pattern("accept\\s+(?:kart[aie]|karegi|kar\\s+leg[ai])|chal(?:eg[ai]|\\s+jaa?y?eg[ai])|manage\\s+ho\\s+ja+[yi]?ega|clear\\s+hai")

/** "par", "lekin" and "bas" start a new thought: "EMI ka issue nahi hai. Bas exam dates..." is two. "4,999" and "1.2" are one. */
const BREAK = /[?!।;]|[.,](?!\d)|(?<!\d)[.,]|(?<![\p{L}\p{M}])(?:par|lekin|but|bas|magar|पर|लेकिन)(?![\p{L}\p{M}])/giu
const clauses = (text: string) => text.split(BREAK)

export type Span = { start: number; end: number }
/** The whole thought a stretch of a line belongs to, out to the nearest break on each side. */
export function clauseAround(text: string, stretch: Span): Span {
  let [start, end] = [0, text.length]
  for (const m of text.matchAll(BREAK)) {
    if (m.index + m[0].length <= stretch.start) start = m.index + m[0].length
    else if (m.index >= stretch.end) {
      end = m.index
      break
    }
  }
  return { start, end }
}

const dismisses = (clause: string) => has(NOT_A_PROBLEM, clause) || has(SETTLED, clause)

/** Topics the learner says are *not* a concern in this line, e.g. "EMI ka issue nahi hai" → fees. */
export function dismissedTopics(text: string): Topic[] {
  return [...new Set(clauses(text).flatMap((clause) => {
    if (!dismisses(clause)) return []
    // "Company accept karti hai" settles whether the degree counts, not the career question itself.
    return has(ACCEPTED, clause) ? ["validity" as const] : topicsIn(clause)
  }))]
}

/** Topics the learner does worry about in this line, e.g. "mujhe time ka dar hai" → time. */
export function voicedConcerns(text: string): Topic[] {
  return [...new Set(clauses(text).flatMap((clause) =>
    !dismisses(clause) && (has(FEAR_WORD, clause) || has(SUSTAIN_TALK, clause)) ? topicsIn(clause) : []))]
}

export const mainTopic = (text: string): Topic | null => topicsIn(text)[0] ?? null
