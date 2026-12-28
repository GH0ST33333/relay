/** Fictional calls, written in a short notation and expanded into exactly what Gemini would send back. For Demo and tests. */
import f01 from "../../samples/F01-exam-timing.json"
import f02 from "../../samples/F02-strong-no-sale.json"
import f03 from "../../samples/F03-hard-flags.json"
import f07 from "../../samples/F07-parent-joins.json"
import f08 from "../../samples/F08-opt-out.json"
import f10a from "../../samples/F10a-cross-call-1.json"
import f10b from "../../samples/F10b-cross-call-2.json"
import f11 from "../../samples/F11-dropped-negation.json"
import type { Envelope } from "../domain/validate/schema"

/** "g6" is the whole line; "g6|EMI ka issue" is part of it. */
type Ref = string
type Hunch = [string, Ref[], "high" | "medium" | "low"] | null

export type Sample = {
  label: "SAMPLE"
  id: string
  title: string
  about: string
  call: { startedAt: string; durationSec: number; alias: string; name: string | null }
  limitations: string[]
  /** who, start, end, words. "O:parent" says who the other person is. */
  turns: [string, string, string, string][]
  review: {
    purpose: string
    goal: [string, Ref[]] | null
    ratings: Record<string, { r?: number; na?: string; unknown?: string; why?: string; ev?: Ref[]; resp?: Ref[]; landed?: boolean; better?: string | null; conf?: string }>
    moments?: { t: string; before?: Ref[]; move: Ref[]; resp?: Ref[]; later?: Ref[]; label: string; landed: boolean | null; alt: string | null }[]
    flags: { code: string; ev: Ref[]; why: string }[]
    learner: {
      motive: Hunch; fear: Hunch; deciders?: [string, Ref[]][]; constraints?: [string, Ref[]][]; stage: string; buying?: Ref[]; red?: Ref[]; style: string | null
      change?: [string, string, number][]; sustain?: [string, string, number][]
    }
    questions: { q: Ref; topic: string; repeats?: Ref[]; answer: Ref[]; status: string; confirmed: boolean | null }[]
    promises: { by: string; do: string; due: string | null; agreed: string; ev: Ref[] }[]
    decisive?: [string, string, string, Ref[]][]
    openness?: [string, number, string | null][]
    coaching: { keep: [string, Ref[]][]; fix: [string, Ref[], string][]; practise: string | null; thirty: [string, string, string | null] }
  }
  strategy: null | {
    hypotheses: { kind: string; say: string; c: number; ev: Ref[]; contrary: Ref[]; alt: string | null; ask: string | null }[]
    deciding: string; whoDecides: string | null; nextObjection: string | null
    leverage: { cares: string; cost: Ref[]; easy: string }
    frame: [string, boolean, string][]
    stall: { twoWay: Ref | null; request: Ref | null; owed: string[]; unanswered: Ref | null; alt: string; noMiss: boolean }
    next: { opener: string | null; ask: string | null; objection: string | null; anchor: string | null; close: string | null; avoid: string[] }
    better: [string, string, string, string][]
    honestLever: boolean
    recommendation: string
  }
}

const SEVERITY: Record<string, string> = {
  false_urgency: "hard", fear_shame: "hard", hidden_total: "hard", no_cost_emi: "hard", guarantee: "hard", approval_misstated: "hard", fake_anchor: "hard", hidden_commitment: "hard",
  learner_suspicion: "review", shrinking_turns: "review", abrupt_end: "review", talking_over: "review",
}
const SPEAKER: Record<string, string> = { C: "COUNSELLOR", L: "LEARNER", O: "OTHER", U: "UNKNOWN" }

export function transcriptOf(s: Sample) {
  return {
    language: "hinglish",
    durationHeard: s.turns.at(-1)?.[2] ?? "00:00",
    limitations: s.limitations,
    turns: s.turns.map(([who, start, end, text], i) => {
      const [code, label] = who.split(":")
      return { g: `g${i + 1}`, speaker: SPEAKER[code ?? ""] ?? "UNKNOWN", otherLabel: label ?? null, speakerConfidence: "high", start, end, text, gloss: null }
    }),
  }
}

/** Expands references against the lines Gemini would have been working from. */
const quoter = (lines: readonly string[]) => (ref: Ref) => {
  const [g = "", ...part] = ref.split("|")
  return { g, quote: part.length ? part.join("|") : lines[Number(g.slice(1)) - 1] ?? "" }
}

export function reviewOf(s: Sample, criterionIds: readonly string[], lines: readonly string[] = s.turns.map((t) => t[3])) {
  const e = quoter(lines)
  const all = (refs: readonly Ref[] | undefined) => (refs ?? []).map(e)
  const hunch = (h: Hunch) => (h ? { statement: h[0], evidence: all(h[1]), confidence: h[2] } : null)
  const { review: r } = s
  return {
    purpose: r.purpose,
    limitations: [] as string[],
    learnerGoal: r.goal ? { statement: r.goal[0], evidence: all(r.goal[1]) } : null,
    ratings: criterionIds.map((criterionId) => {
      const x = r.ratings[criterionId] ?? { unknown: "This call doesn't show enough to judge it." }
      const status = x.na !== undefined ? "na" : x.unknown !== undefined ? "unknown" : "rated"
      return {
        criterionId, status, rating: x.r ?? null, landed: x.landed ?? null, reason: x.why ?? x.na ?? x.unknown ?? "", evidence: all(x.ev), responseEvidence: all(x.resp),
        betterLine: x.better ?? null, confidence: x.conf ?? "medium",
      }
    }),
    moments: (r.moments ?? []).map((m) => ({ technique: m.t, before: all(m.before), move: all(m.move), response: all(m.resp), later: all(m.later), responseLabel: m.label, landed: m.landed, alternativeReading: m.alt })),
    flags: r.flags.map((f) => ({ code: f.code, severity: SEVERITY[f.code] ?? "penalty", evidence: all(f.ev), explanation: f.why, verification: "verify_before_repeating" })),
    learner: {
      primaryMotive: hunch(r.learner.motive), hiddenFear: hunch(r.learner.fear),
      decisionMakers: (r.learner.deciders ?? []).map(([who, ev]) => ({ who, evidence: all(ev) })),
      constraints: (r.learner.constraints ?? []).map(([statement, ev]) => ({ statement, evidence: all(ev) })),
      awarenessStage: r.learner.stage, buyingSignals: all(r.learner.buying), redFlags: all(r.learner.red), style: r.learner.style,
      changeTalk: (r.learner.change ?? []).map(([g, kind, strength]) => ({ g, kind, strength })),
      sustainTalk: (r.learner.sustain ?? []).map(([g, kind, strength]) => ({ g, kind, strength })),
    },
    questions: r.questions.map((q) => ({ question: e(q.q), topic: q.topic, repeats: all(q.repeats), answerEvidence: all(q.answer), status: q.status, learnerConfirmed: q.confirmed })),
    promises: r.promises.map((p) => ({ owner: p.by, action: p.do, dueWords: p.due, agreement: p.agreed, evidence: all(p.ev) })),
    decisiveMoments: (r.decisive ?? []).map(([g, direction, summary, ev]) => ({ g, direction, summary, evidence: all(ev) })),
    openness: (r.openness ?? []).map(([g, value, cause]) => ({ g, value, cause })),
    coaching: {
      keep: r.coaching.keep.map(([text, ev]) => ({ text, evidence: all(ev) })),
      fix: r.coaching.fix.map(([text, ev, betterLine]) => ({ text, evidence: all(ev), betterLine })),
      practiseLine: r.coaching.practise,
      thirtySecond: { strongest: r.coaching.thirty[0], fix: r.coaching.thirty[1], openQuestion: r.coaching.thirty[2] },
    },
  }
}

export function strategyOf(s: Sample, lines: readonly string[] = s.turns.map((t) => t[3])) {
  const p = s.strategy
  if (!p) return null
  const e = quoter(lines)
  const maybe = (ref: Ref | null) => (ref ? e(ref) : null)
  return {
    read: {
      hypotheses: p.hypotheses.map((h) => ({ kind: h.kind, statement: h.say, confidence: h.c, evidence: h.ev.map(e), contrary: h.contrary.map(e), alternative: h.alt, tellApart: h.ask })),
      realDecision: p.deciding, whoDecides: p.whoDecides, likelyNextObjection: p.nextObjection,
    },
    leverage: { caresMost: p.leverage.cares, costOfWaitingInTheirWords: p.leverage.cost.map(e), whatMakesYesEasy: p.leverage.easy },
    frameMoments: p.frame.map(([g, held, summary]) => ({ g, held, summary })),
    stall: { lastTwoWay: maybe(p.stall.twoWay), lastClearRequest: maybe(p.stall.request), owed: p.stall.owed, firstUnanswered: maybe(p.stall.unanswered), alternativeExplanation: p.stall.alt, noMiss: p.stall.noMiss },
    nextCall: { opener: p.next.opener, firstQuestion: p.next.ask, objectionPlan: p.next.objection, anchor: p.next.anchor, close: p.next.close, avoid: p.next.avoid },
    sayDifferently: p.better.map(([g, mine, better, why]) => ({ g, mine, better, why })),
    honestLever: p.honestLever,
    recommendation: p.recommendation,
  }
}

/** What Gemini would paste back for this packet. */
export function sampleAnswer(s: Sample, envelope: Envelope, criterionIds: readonly string[]): string {
  const body = envelope.step === "transcribe" ? transcriptOf(s)
    : envelope.step === "review_with_transcript" ? { transcript: transcriptOf(s), review: reviewOf(s, criterionIds) }
      : envelope.step === "review" ? reviewOf(s, criterionIds) : strategyOf(s)
  return `\`\`\`json\n${JSON.stringify({ ...envelope, ...body }, null, 1)}\n\`\`\``
}

const load = (json: unknown) => json as Sample

/**
 * F14's arithmetic as a call I can open: F2 with one fake deadline added, and ratings that give exactly 88 and 84.
 */
function arithmetic(base: Sample): Sample {
  const three = ["A.listening", "A.clarity_accuracy", "A.objection_handling", "A.next_step", "B.learner_voiced_plan", "B.tentative_label", "B.change_talk_shift", "B.decision_maker", "B.hesitation_check", "B.advance", "B.true_anchor"]
  const line = "Perfect. Toh fees clear hai, exam dates aur weekly plan main kal bhejunga, aur Monday 7 baje baat karte hain. Waise kal se fees badh jayegi. Kuch miss kiya?"
  return {
    ...base, id: "F14", title: "Flag arithmetic", about: "Fictional. A strong call with one fake deadline: 88 and 84 make 86, and a confirmed hard flag caps it at 60.",
    call: { ...base.call, startedAt: "2026-12-17T12:10:00+05:30", alias: "R-007" },
    turns: base.turns.map((t, i) => (i === 28 ? [t[0], t[1], t[2], line] : t)),
    review: {
      ...base.review,
      ratings: Object.fromEntries(Object.entries(base.review.ratings).map(([id, x]) => [id, { ...x, r: three.includes(id) ? 3 : 4 }])),
      flags: [{ code: "false_urgency", ev: ["g29|kal se fees badh jayegi"], why: "Adds a deadline with no date or source." }],
    },
  }
}

export const SAMPLES = {
  F01: load(f01), F02: load(f02), F03: load(f03), F07: load(f07), F08: load(f08), F10a: load(f10a), F10b: load(f10b), F11: load(f11), F14: arithmetic(load(f02)),
}
