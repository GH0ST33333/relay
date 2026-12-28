/** Appendix B, as data. Where a listed phrase would misfire in ordinary counselling, the note says how it was narrowed. */
import { hits, pattern, phrases, tokens, w } from "./match"

export const POLITENESS = [
  "haan", "haan ji", "ha ji", "ji", "ji sir", "ji haan", "ji ma'am", "theek hai", "theek", "ok", "okay", "ok sir", "okay sir",
  "hmm", "hmmm", "hm", "achha", "right", "sahi", "sahi hai", "haanji", "yes", "yes sir", "sir", "ma'am",
]

/** Every word that can appear in a turn that says nothing but "I'm still here". */
const POLITE_WORDS = new Set([
  ...POLITENESS.flatMap((p) => tokens(p)),
  "thik", "teek", "he", "hai", "acha", "accha", "haa", "han", "ha", "jee", "hmmmm", "mhm", "oh", "ohh", "okey", "k", "yeah", "yep",
  "हाँ", "हां", "जी", "ठीक", "है", "अच्छा", "सही", "सर", "ओके", "हम्म",
])

/** True when the whole turn is politeness, repeated or not: "haan ji, haan ji". Never a commitment. */
export function isPoliteness(text: string): boolean {
  const all = tokens(text)
  return all.length > 0 && all.length <= 8 && all.every((t) => POLITE_WORDS.has(t))
}

const FIRST_PERSON_WANT = [
  `${w("mujhe")}[^.?!]{0,40}?(?:chahiye|चाहिए)`,
  "(?:degree|mba|mca|bba|bca|admission|course|certificate)\\s+chahiye",
]

export const CHANGE_TALK = {
  // "chahiye" alone is usually "should" ("dates pata honi chahiye"), so it needs "mujhe" or a course before it.
  desire: pattern([w("karna hai"), "karni\\s+(?:hai|he)", "chaht[ai]\\s+(?:hoon|hun|hu)", w("mann hai"), "interest(?:ed)?\\s+(?:hai|hoon|hun|hu)", ...FIRST_PERSON_WANT, "i\\s+want", "would\\s+like", "करना\\s+है", "चाहता\\s+हूँ", "चाहती\\s+हूँ"].join("|")),
  ability: pattern(["(?:manage\\s+)?ho\\s+ja+[yi]?ega", "kar\\s+l(?:u|oo)ng[ai]", "nikal\\s+sakt[ai]\\s+(?:hoon|hun|hu)", "nikal\\s+l(?:u|oo)ng[ai]", "possible\\s+hai", "i\\s+can", "हो\\s+जाएगा", "कर\\s+लूंगा"].join("|")),
  reason: phrases(["promotion ke liye", "growth ke liye", "salary badhegi", "govt job ke liye", "government job ke liye", "eligibility ke liye", "degree chahiye job mein", "family ke liye", "career ke liye", "gap fill", "प्रमोशन के लिए"]),
  need: pattern([w("zaroori hai"), "important\\s+hai", "karna\\s+hi\\s+(?:padega|hai|hoga)", "need\\s+hai", "must\\s+hai", "ज़?रूरी\\s+है", "जरूरी\\s+है"].join("|")),
  commitment: pattern(["pakka", `(?:kar|bhar|register\\s+kar|pay\\s+kar|complete\\s+kar)\\s+(?:dunga|dungi|doonga|doongi)`, "confirm\\s+karta\\s+(?:hoon|hun|hu)", "final\\s+hai", "done\\s+(?:hai|sir)", "(?:call|baat)\\s+kar(?:u|oo)ng[ai]", "bhej(?:u|oo)ng[ai]", "bhej\\s+(?:dunga|dungi|doonga)", "पक्का", "भर\\s+दूंगा", "कर\\s+दूंगा"].join("|")),
  activation: pattern(["bhej\\s+det[ai]\\s+(?:hoon|hun|hu)", "(?:documents?|marksheet|id|form|payment)\\s+(?:bhejt[ai]|bhar\\s+det[ai]|kar\\s+det[ai])\\s+(?:hoon|hun|hu)", "form\\s+bhar\\s+det[ai]\\s+(?:hoon|hun|hu)", "भेज\\s+देता\\s+हूँ"].join("|")),
  taking_steps: pattern(["bhar\\s+di?ya", "bhej\\s+di?ya", "baat\\s+kar\\s+li", "dekh\\s+li?ya", "register\\s+kar\\s+li?ya", "payment\\s+kar\\s+di(?:ya)?", "भर\\s+दिया", "भेज\\s+दिया"].join("|")),
} as const

/** Order matters: the strongest reading of a turn wins. */
export const CHANGE_STRENGTH: Record<keyof typeof CHANGE_TALK, 1 | 2 | 3> = {
  taking_steps: 3, activation: 3, commitment: 3, need: 2, reason: 2, ability: 1, desire: 1,
}

export const SUSTAIN_TALK = pattern([
  w("abhi nahi"), w("baad mein"), "soch\\s+ke", "sochna\\s+padega", "soch(?:unga|ungi|ta\\s+hoon|te\\s+hain)", "dekhte\\s+(?:hain|hai)", "dekh(?:unga|ungi|\\s+lunga|\\s+lungi)",
  `${w("ghar pe")}\\s+(?:pooch|puch|baat)\\w*`, "(?:family|ghar\\s+wal\\w+|papa|mummy|wife|husband)\\s+se\\s+(?:pooch|puch|baat)\\w*",
  w("mehenga"), "zyada\\s+(?:hai|he|lag)", `budget\\s+${w("nahi")}`, "budget\\s+(?:kam|tight)", `time\\s+${w("nahi")}`, "busy\\s+(?:hoon|hun|hu)",
  `pata\\s+${w("nahi")}`, `sure\\s+${w("nahi")}`, "(?:online\\s+)?degree\\s+ki\\s+(?:koi\\s+)?value", "(?:fake|fraud)\\s+(?:toh|to)\\s+nahi", "scam",
  `interest(?:ed)?\\s+${w("nahi")}`, `(?:zaroorat|zarurat|jarurat)\\s+${w("nahi")}`, `abhi\\s+jaldi\\s+${w("nahi")}`,
  "अभी\\s+नहीं", "बाद\\s+में", "महंगा\\s+है", "सोच\\s+के", "घर\\s+पे\\s+पूछ\\S*",
].join("|"))

export const HESITATION_START = /^\s*(?:\[pause\s*(?:[2-9]|\d\d)(?:\.\d+)?\s*s?[^\]]*\]|(?:u+m+|u+h+|e+r+|matlab|woh?|haan\s+toh?|dekhiye|dekhte\s+(?:hain|hai)|soch\s+ke|actually|basically|मतलब|वो|उम्म)(?![\p{L}\p{M}]))/iu

const NOT = `(?:${w("nahi")}|${w("mat")}|not|no|never|cannot|(?:can|don|won|isn|didn|doesn|couldn|wouldn|shouldn|wasn|aren|haven|hasn)['’]?t)`
const NEGATION = pattern(`${NOT}(?:[\\s,]+${NOT})*`)
/** How often a stretch of talk says no. "Nahi nahi" is one no, so losing the echo changes nothing. */
export const negations = (text: string) => hits(NEGATION, text).length

/** Only for comparing calls and questions. Never for spotting a negation (Appendix B). */
export const STOP_WORDS = new Set([
  "hai", "hain", "he", "ka", "ki", "ke", "ko", "se", "mein", "me", "par", "pe", "toh", "to", "bhi", "aur", "ya", "ye", "yeh", "wo", "woh", "ek", "kya",
  "na", "nahi", "nahin", "nai", "the", "a", "an", "is", "are", "and", "or", "of", "in", "it", "sir", "ji", "haan", "ha", "han", "maam",
  // Added: words that carry no topic in these calls and would make unrelated questions look alike.
  "main", "mai", "hum", "aap", "ap", "mujhe", "mera", "meri", "mere", "aapka", "aapki", "aapke", "aapko", "tha", "thi", "ho", "hota", "hoti", "hote", "hoon", "hun",
  "kar", "karna", "karne", "karta", "karte", "kab", "kaise", "kaisa", "kitna", "kitni", "kitne", "kaun", "kahan", "kyun", "kyu", "padega", "padegi", "sakta", "sakte", "sakti",
  "ab", "abhi", "fir", "phir", "bas", "ok", "okay", "acha", "achha", "matlab", "thoda", "i", "you", "we", "my", "your", "for", "on", "at", "with", "do", "does", "can", "will", "what", "how", "when",
  "karti", "karo", "karke", "hoga", "hogi", "honge", "pehle", "pata", "baare", "baar", "bata", "batao", "bataiye", "dijiye", "lagta", "lagti", "lag", "unka", "unke", "is", "us", "isse", "usse", "apna", "apne", "apni", "bilkul", "zyada", "jaise", "waise", "yahi", "wahi",
  // English words that fill Gemini's statements without saying what they are about.
  "that", "this", "be", "not", "no", "about", "want", "wants", "need", "needs", "because", "so", "their", "they", "them", "he", "she", "his", "her", "has", "have", "from", "by", "as", "but", "if", "than", "then", "there", "would", "could", "should", "more", "most", "very", "learner", "kshitij", "whether", "may", "might", "also", "who", "which", "into", "out", "over", "after", "before", "while", "being", "been", "was", "were",
  "wala", "wali", "wale", "raha", "rahi", "rahe", "gaya", "gayi", "liye", "agar", "jo", "hi", "koi", "kuch", "sab", "chahiye", "honi", "hona", "hone", "है", "हैं", "का", "की", "के", "को", "से", "में", "पर", "तो", "भी", "और", "या", "ये", "वो", "क्या", "ना", "नहीं", "जी", "हाँ", "सर",
])

/** Things a learner worries about or wants. A tentative label has to name one of these (§8.1). */
export const FEELING_OR_MOTIVE = pattern([
  "dar", "darr", "tension", "chinta", "fikar", "fikr", "worr(?:y|ied)", "concern", "doubt", "confus\\w*", "pressure", "stress", "pareshan\\w*", "hesitat\\w*", "trust", "bharosa",
  "promotion", "growth", "career", "switch", "family", "budget", "fees?", "time", "shift", "exam\\w*", "value", "valid\\w*", "importan\\w*", "zaroori", "matter", "डर", "चिंता", "टेंशन", "भरोसा",
].join("|"))

/** A real worry word, stricter than the list above. */
export const FEAR_WORD = pattern("dar|darr|tension|chinta|fikar|fikr|worr(?:y|ied)|concern|doubt|dikkat|problem|issue|pareshani|risk|clash|डर|चिंता|दिक्कत|समस्या")

export const PROBLEM_WORD = pattern([
  "problem", "dikkat", "issue", "mushkil", "pareshani", "clash", "atk[ai]\\w*", "stuck", "ruk[ai]?\\s+(?:gaya|gayi|hua|hui|raha)", "miss\\s+ho", "rotate", "shift", "nahi\\s+mil\\w*", "time\\s+nahi",
  "promotion\\s+nahi", "kam\\s+salary", "dar", "tension", "दिक्कत", "समस्या", "मुश्किल",
].join("|"))
