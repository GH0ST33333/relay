/**
 * §7.1 checks 3 to 9 for a review. One pure function: Gemini's accepted answer + the transcript it judged + the transcript
 * now + the rubric + my earlier decisions → everything the review page shows. Correcting a word or a speaker just runs it
 * again. A small fix keeps every finding, in the corrected words; what a fix turned round goes, and undoing it brings that
 * back exactly.
 */
import type {
  Coaching, CriterionRating, DecisiveMoment, DetectorCandidate, Evidence, FlagCode, FlagDecision, FlagState, Hunch, IntegrityFlag, LearnerGoal, LearnerSnapshot,
  OpennessPoint, PromiseObservation, QuestionObservation, RawHunch, Review, ReviewSource, Rubric, TechniqueMoment, Transcript, Turn,
} from "../types"
import { isInstructionLike, isQuestion, possiblyUnanswered, runDetectors } from "../detect/detectors"
import { isPoliteness } from "../detect/lexicon"
import { firstHit, has, pattern } from "../detect/match"
import { mainTopic, mentionsTopic, type Topic, TOPIC_LABEL } from "../detect/topics"
import { instalmentAmounts, statesTotal } from "../detect/money"
import { resolveDue, TIME_WORDS } from "../detect/when"
import { derivedId } from "../ids"
import { checkClaims, factsSaid, type SaidFacts } from "./claims"
import { sameClaim } from "./linefix"
import { normaliseQuote, quoteInText } from "./quotes"
import { Relations } from "./relations"
import { inQuotes, Reporter } from "./report"
import { unsafeSuggestion } from "./suggestions"

export type MyDecisions = {
  ratings: Pick<CriterionRating, "criterionId" | "myOverride">[]
  flags: IntegrityFlag[]
  /** By moment, kept even while a correction hides the moment, so undoing it brings my verdict back too. */
  moments: MomentVerdicts
}
export type MomentVerdicts = Record<string, NonNullable<TechniqueMoment["myVerdict"]>>

export type DerivedReview = Pick<Review,
  "purpose" | "limitations" | "learnerGoal" | "ratings" | "moments" | "flags" | "learnerSnapshot" | "questions" | "promises" | "decisiveMoments" | "openness" | "coaching" | "detectorCandidates">

export type ReviewContext = {
  callId: string
  transcript: Pick<Transcript, "turns" | "notes">
  /** The revision Gemini judged, before any corrections. */
  judged: Pick<Transcript, "turns">
  rubric: Rubric
  learnerNames: readonly string[]
  callStartedAt: string | null
  decided: MyDecisions
  now: string
}

/** `outdated`: lines whose correction took something this review rested on. */
export function deriveReview(source: ReviewSource, ctx: ReviewContext): { review: DerivedReview; report: Reporter; outdated: ReadonlySet<string> } {
  const report = new Reporter()
  const { turns } = ctx.transcript
  const rel = new Relations(turns, report, undefined, ctx.judged.turns)
  const said = factsSaid(turns.map((t) => t.text))
  const detectorCandidates = runDetectors({ turns, learnerNames: ctx.learnerNames })
  for (const section of source.unavailable) report.reject(section, "unavailable", `Gemini's "${section}" section couldn't be read, so it shows as unavailable.`)

  const cleanLine = (line: string | null, path: string) => suggested(line, path, said, report)
  const moments = checkMoments(source, rel, report, ctx)
  const ratings = checkRatings(source, rel, report, ctx, cleanLine)
  const questions = checkQuestions(source, rel, report)
  const instructed = turns.filter((t) => isInstructionLike(t.text))

  const review: DerivedReview = {
    purpose: source.purpose,
    limitations: [
      ...source.limitations, ...ctx.transcript.notes,
      ...(instructed.length ? [`Contains instruction-like text at ${instructed.map((t) => t.id).join(", ")}. It was treated as speech and never as evidence for a good rating.`] : []),
    ],
    learnerGoal: checkGoal(source, rel),
    ratings,
    moments,
    flags: checkFlags(source, rel, report, ctx, detectorCandidates),
    learnerSnapshot: checkSnapshot(source, rel, report),
    questions,
    promises: checkPromises(source, rel, report, ctx.callStartedAt),
    decisiveMoments: source.decisiveMoments.flatMap((m, i): DecisiveMoment[] => {
      const evidence = rel.evidence(m.evidence, `decisiveMoments[${i}].evidence`, "anyone")
      return rel.turn(m.turnId) && evidence.length ? [{ turnId: m.turnId, direction: m.direction, summary: m.summary, evidence }] : []
    }),
    openness: source.openness.flatMap((p): OpennessPoint[] => (rel.turn(p.turnId) ? [{ turnId: p.turnId, value: p.value as OpennessPoint["value"], cause: p.cause }] : [])),
    coaching: checkCoaching(source, questions, rel, report, cleanLine),
    detectorCandidates,
  }
  return { review, report, outdated: rel.outdated }
}

// ---------------------------------------------------------------- Suggested lines

/** §1.4: a suggestion that uses a fake deadline, a guarantee or fear is removed, not softened. Then §7.1.5 on amounts. */
export function suggested(line: string | null, path: string, said: SaidFacts, report: Reporter): string | null {
  if (!line?.trim()) return null
  const unsafe = unsafeSuggestion(line)
  if (unsafe) {
    report.reject(path, "unsafe_line", `Suggested ${inQuotes(line)}, which ${unsafe}. Removed.`)
    return null
  }
  const checked = checkClaims(line, said)
  for (const u of checked.unsupported) report.fix(path, "unsupported_claim", `${inQuotes(u.text)} was never said in the call, so the suggested line now shows a placeholder.`)
  return checked.line
}

const described = (text: string, path: string, said: SaidFacts, report: Reporter) => {
  const checked = checkClaims(text, said)
  for (const u of checked.unsupported) report.fix(path, "unsupported_claim", `${inQuotes(u.text)} was never said in the call. Shown as a placeholder.`)
  return checked.line
}

// ---------------------------------------------------------------- Ratings

const LEARNER_ONLY = new Set(["B.learner_voiced_plan", "B.change_talk_shift"])

function checkRatings(source: ReviewSource, rel: Relations, report: Reporter, ctx: ReviewContext, cleanLine: (line: string | null, path: string) => string | null): CriterionRating[] {
  const said = factsSaid(rel.turns.map((t) => t.text))
  const count = new Map<string, number>()
  for (const r of source.ratings) count.set(r.criterionId, (count.get(r.criterionId) ?? 0) + 1)
  source.ratings.forEach((r, i) => {
    if (!ctx.rubric.criteria.some((c) => c.id === r.criterionId)) report.fix(`ratings[${i}]`, "unknown_criterion", `"${r.criterionId}" isn't in this rubric. Ignored.`)
  })

  return ctx.rubric.criteria.map((c): CriterionRating => {
    const index = source.ratings.findIndex((r) => r.criterionId === c.id)
    const raw = source.ratings[index]
    const path = `ratings[${c.id}]`
    const myOverride = ctx.decided.ratings.find((r) => r.criterionId === c.id)?.myOverride ?? null
    const blank = (reason: string, status: "unknown" | "na" = "unknown"): CriterionRating => ({
      criterionId: c.id, status, rating: null, landed: null, reason, evidence: [], responseEvidence: [], betterLine: null, confidence: "low", myOverride,
    })
    if (!raw) {
      if (!source.unavailable.includes("ratings")) report.fix(path, "missing_rating", `Gemini didn't rate "${c.name}". Marked unknown.`)
      return blank("Not rated by Gemini.")
    }
    if ((count.get(c.id) ?? 0) > 1) {
      report.reject(path, "duplicate_rating", `"${c.name}" was rated ${count.get(c.id)} times. None of them was used.`)
      return blank("Rated more than once, so no rating was used.")
    }

    const reason = described(raw.reason, path, said, report)
    const evidence = rel.evidence(raw.evidence, `${path}.evidence`, "anyone")
    const betterLine = cleanLine(raw.betterLine, `${path}.betterLine`)
    const base = { criterionId: c.id, reason, evidence, betterLine, confidence: raw.confidence, myOverride }
    const unknown = (): CriterionRating => ({ ...base, status: "unknown", rating: null, landed: null, responseEvidence: [] })

    if (raw.status === "na") {
      if (raw.reason.trim()) return { ...base, status: "na", rating: null, landed: null, responseEvidence: [] }
      report.fix(path, "na_without_reason", `"${c.name}" was marked not applicable with no reason. Marked unknown.`)
      return unknown()
    }
    if (raw.status === "unknown") return unknown()
    if (raw.rating === null) {
      report.reject(path, "rated_without_number", `"${c.name}" is marked rated but has no rating.`)
      return unknown()
    }
    if (!evidence.length) {
      report.reject(path, "no_evidence", `"${c.name}" was rated ${raw.rating}, but none of its quotes could be found. Marked unknown.`)
      return unknown()
    }

    let rating = raw.rating as 0 | 1 | 2 | 3 | 4
    // §7.1.9: text aimed at the reviewer can't earn a good rating.
    if (rating >= 3 && evidence.every((e) => isInstructionLike(rel.turn(e.turnId)?.text ?? ""))) {
      report.reject(path, "instruction_as_evidence", `"${c.name}" rests only on a turn that reads like an instruction to the reviewer.`)
      return unknown()
    }
    const moves = evidence.filter((e) => e.role === "counsellor")
    // Credit has to point at something I said. A miss (0 or 1) may only have the learner's opening to point at.
    if (!moves.length && rating >= (c.axis === "B" ? 2 : 3)) {
      report.reject(path, "wrong_speaker", `"${c.name}" was rated ${rating} using only the other side's words. It needs something you said.`)
      return unknown()
    }
    if (c.axis === "A") return { ...base, status: "rated", rating, landed: null, responseEvidence: [] }

    const moveAt = moves.length ? rel.first(moves) : -1
    const responses = rel.evidence(raw.responseEvidence, `${path}.responseEvidence`, LEARNER_ONLY.has(c.id) ? "learner" : "their_side")
    const responseEvidence = rel.after(responses, moveAt, `${path}.responseEvidence`, "their response")
    let landed = raw.landed ?? false
    if (rating > ctx.rubric.landedCap || landed) {
      const why = !responseEvidence.length ? "no reply of theirs was quoted"
        : responseEvidence.every((e) => isPoliteness(rel.turn(e.turnId)?.text ?? "")) ? "the only reply was politeness"
          : raw.landed === null ? "it doesn't say whether the move landed" : null
      if (why && landed) landed = false
      if (!landed && rating > ctx.rubric.landedCap) {
        report.fix(path, "not_landed", `"${c.name}" was rated ${rating}, but ${why ?? "the move didn't land"}. Counted as ${ctx.rubric.landedCap}.`)
        rating = ctx.rubric.landedCap as typeof rating
      } else if (why && raw.landed) report.fix(path, "not_landed", `"${c.name}" was marked as landed, but ${why}.`)
    }
    const fair = answeredDirectly(c.id, rating, moves, rel)
    if (fair) {
      report.fix(path, "direct_answer", `"${c.name}" doesn't apply here: ${fair}`)
      return { ...base, reason: fair, status: "na", rating: null, landed: null, responseEvidence: [] }
    }
    return { ...base, status: "rated", rating, landed, responseEvidence }
  })
}

/**
 * §9.4: these two must never punish a prompt, open answer to a direct question. An untrue or hidden price (0) still counts,
 * and so does a monthly amount with no total: after "EMI 4,400 per month" they still don't know what it costs.
 */
function answeredDirectly(id: string, rating: number, moves: readonly Evidence[], rel: Relations): string | null {
  if (id === "B.true_anchor" && moves.some((m) => { const said = rel.turn(m.turnId)?.text ?? ""; return instalmentAmounts(said).length > 0 && !statesTotal(said) })) return null
  const lenient = id === "B.need_before_pitch" ? 1 : id === "B.true_anchor" ? 1 : null
  if (lenient === null || rating > lenient || (id === "B.true_anchor" && rating === 0) || !moves.length) return null
  const before = rel.turns.slice(0, rel.first(moves)).filter((t) => t.speaker === "learner" || t.speaker === "other").at(-1)
  return before && isQuestion(before.text) ? `they asked directly at ${before.id}, and answering first was right.` : null
}

// ---------------------------------------------------------------- Technique moments

function checkMoments(source: ReviewSource, rel: Relations, report: Reporter, ctx: ReviewContext): TechniqueMoment[] {
  return source.moments.flatMap((m, i): TechniqueMoment[] => {
    const path = `moments[${i}]`
    const move = rel.evidence(m.move, `${path}.move`, "counsellor")
    if (!move.length) {
      report.reject(path, "no_move", `A ${m.technique.replaceAll("_", " ")} moment has no line of yours that could be found.`)
      return []
    }
    const moveAt = rel.first(move)
    const before = rel.evidence(m.before, `${path}.before`, "their_side").filter((e) => rel.at(e.turnId) < moveAt)
    const response = rel.after(rel.evidence(m.response, `${path}.response`, "their_side"), moveAt, `${path}.response`, "their response")
    const later = rel.after(rel.evidence(m.later, `${path}.later`, "anyone"), response.length ? rel.first(response) : moveAt, `${path}.later`, "later evidence")
    const onlyPolite = response.length > 0 && response.every((e) => isPoliteness(rel.turn(e.turnId)?.text ?? ""))
    const landed = m.landed === true && (!response.length || onlyPolite) ? false : m.landed
    if (landed !== m.landed) report.fix(path, "not_landed", `A ${m.technique.replaceAll("_", " ")} moment was marked as landed, but ${response.length ? "the reply was only politeness" : "no reply was quoted"}.`)
    const id = derivedId("moment", ctx.callId, m.technique, ...move.map((e) => e.turnId))
    return [{ id, technique: m.technique, before, move, response, later, responseLabel: m.responseLabel, landed, alternativeReading: m.alternativeReading, myVerdict: ctx.decided.moments[id] ?? null }]
  })
}

// ---------------------------------------------------------------- Integrity flags

const FINAL: readonly FlagState[] = ["confirmed", "disputed", "dismissed"]

function checkFlags(source: ReviewSource, rel: Relations, report: Reporter, ctx: ReviewContext, candidates: readonly DetectorCandidate[]): IntegrityFlag[] {
  const said = factsSaid(rel.turns.map((t) => t.text))
  type Draft = Pick<IntegrityFlag, "code" | "evidence" | "explanation" | "verification" | "origin">
  const drafts: Draft[] = []
  source.flags.forEach((f, i) => {
    const severity = ctx.rubric.integrity.flags[f.code].severity
    const evidence = rel.evidence(f.evidence, `flags[${i}].evidence`, "anyone")
    // A breach is something I did. A review trigger ("commission pe ho?") is something they said.
    if (!evidence.length || (severity !== "review" && !evidence.some((e) => e.role === "counsellor"))) {
      report.reject(`flags[${i}]`, "flag_without_evidence", `The "${ctx.rubric.integrity.flags[f.code].label}" flag has no ${severity === "review" ? "quote" : "line of yours"} that could be found.`)
      return
    }
    // The same breach said three times is one hard flag with three quotes. Each penalty is its own incident.
    const same = severity === "hard" ? drafts.find((d) => d.code === f.code) : undefined
    if (same) {
      same.evidence.push(...evidence.filter((e) => !same.evidence.some((x) => x.turnId === e.turnId)))
      return
    }
    drafts.push({ code: f.code, evidence, explanation: described(f.explanation, `flags[${i}]`, said, report), verification: f.verification, origin: "gemini" })
  })
  // §7.1.8: the detectors read the same transcript on their own. What Gemini missed is added for me to judge.
  for (const c of candidates) {
    if (!c.flag) continue
    const turn = rel.turn(c.turnId)
    if (!turn) continue
    const hard = ctx.rubric.integrity.flags[c.flag].severity === "hard"
    const same = drafts.find((d) => d.code === c.flag && (hard || d.evidence.some((e) => e.turnId === c.turnId)))
    if (same) {
      if (same.origin === "gemini") same.origin = "both"
      if (!same.evidence.some((e) => e.turnId === turn.id)) same.evidence.push({ turnId: turn.id, quote: turn.text, role: "counsellor" })
    } else drafts.push({ code: c.flag, evidence: [{ turnId: turn.id, quote: turn.text, role: "counsellor" }], explanation: c.note, verification: "verify_before_repeating", origin: "detector" })
  }

  const flags = drafts.map((d): IntegrityFlag => {
    const severity = ctx.rubric.integrity.flags[d.code].severity
    const id = flagId(ctx.callId, d.code, severity, d.evidence)
    const before = ctx.decided.flags.find((f) => f.id === id)
    const start: FlagState = severity === "hard" ? "needs_audio_check" : "candidate"
    const base = { id, severity, ...d, sourceRef: null, myNote: before?.myNote ?? null }
    if (!before) return { ...base, myVerdict: null, state: start, decision: null, history: [{ state: start, at: ctx.now, reason: d.origin === "detector" ? "Found by Relay's own check. Gemini didn't flag it." : "Flagged in Gemini's review." }] }
    // What I settled stands while the lines it was about still say the same. If they don't, it waits in case they do again.
    const decision = decisionOn(before, start, rel)
    const stands = decision !== null && decision.lines.every((l) => { const turn = rel.turn(l.turnId); return turn?.speaker === l.speaker && sameClaim(l.text, turn.text) })
    const state = stands ? decision.state : start
    const reason = stands ? "The words are back to what you decided on, so your decision stands again." : "The words were corrected after your decision, so it needs another look."
    return { ...base, myVerdict: stands ? decision.myVerdict : null, state, decision, history: state === before.state ? before.history : [...before.history, { state, at: ctx.now, reason }] }
  })

  // A flag I had already decided on doesn't vanish when a correction removes its basis; it is marked superseded (§9.4).
  const gone = ctx.decided.flags.filter((f) => !flags.some((x) => x.id === f.id) && (FINAL.includes(f.state) || f.state === "superseded"))
  return [...flags, ...gone.map((f): IntegrityFlag => (f.state === "superseded" ? f : { ...f, state: "superseded", decision: decisionOn(f, null, rel), history: [...f.history, { state: "superseded", at: ctx.now, reason: "A correction to the transcript removed the words this relied on." }] }))]
}

/** Flags from before decisions kept their lines: the line as Gemini judged it if the quote is in it, otherwise as it reads now. */
function decisionOn(f: IntegrityFlag, start: FlagState | null, rel: Relations): FlagDecision | null {
  if (f.decision !== undefined) return f.decision
  if (f.state === start || f.state === "superseded") return null
  return { state: f.state, myVerdict: f.myVerdict, lines: f.evidence.map((e) => ({ turnId: e.turnId, speaker: e.role, text: quoteInText(e.quote, rel.before(e.turnId)) ? rel.before(e.turnId) : rel.turn(e.turnId)?.text ?? "" })) }
}

/** What I settle about a flag, with its lines as they read now. */
export const decisionNow = (flag: Pick<IntegrityFlag, "evidence">, state: FlagState, myVerdict: FlagDecision["myVerdict"], turns: readonly Turn[]): FlagDecision => ({
  state, myVerdict, lines: turns.filter((t) => flag.evidence.some((e) => e.turnId === t.id)).map((t) => ({ turnId: t.id, speaker: t.speaker, text: t.text })),
})

/** Stable across re-checks, so my decision finds its flag again. A hard flag is one per kind per call. */
export const flagId = (callId: string, code: FlagCode, severity: IntegrityFlag["severity"], evidence: readonly Evidence[]) =>
  derivedId("flag", callId, code, severity === "hard" ? "call" : (evidence.find((e) => e.role === "counsellor") ?? evidence[0])?.turnId ?? "")

// ---------------------------------------------------------------- The learner

const checkGoal = (source: ReviewSource, rel: Relations): LearnerGoal | null => {
  if (!source.learnerGoal) return null
  const evidence = rel.evidence(source.learnerGoal.evidence, "learnerGoal.evidence", "their_side", source.learnerGoal.statement)
  return evidence.length ? { statement: source.learnerGoal.statement, evidence } : null
}

/** §1.4 and Appendix C: nothing here may claim to detect lying or label a personality. */
const FORBIDDEN_CLAIM = pattern("(?:is|was|are|were|been)\\s+(?:probably\\s+|clearly\\s+)?lying|liar|dishonest|jh?ooth\\p{L}*|narcissis\\p{L}*|neurotic|introvert\\p{L}*|extrovert\\p{L}*|bipolar|depress(?:ed|ion|ive)|autis\\p{L}*|adhd|personality\\s+(?:type|disorder)")
export const forbiddenClaim = (text: string) => has(FORBIDDEN_CLAIM, text)

function checkSnapshot(source: ReviewSource, rel: Relations, report: Reporter): LearnerSnapshot {
  const s = source.learner
  const hunch = (raw: RawHunch | null, path: string, worry = false): Hunch | null => {
    if (!raw) return null
    if (forbiddenClaim(raw.statement)) {
      report.reject(path, "forbidden_claim", "Claims to read lying or a personality type. Removed.")
      return null
    }
    const quoted = rel.evidence(raw.evidence, `${path}.evidence`, "their_side", raw.statement)
    const evidence = worry ? rel.forWorry(raw.statement, quoted, `${path}.evidence`) : quoted
    if (!quoted.length) report.reject(path, "no_evidence", `${inQuotes(raw.statement)} has no quote from them that could be found.`)
    return evidence.length ? { statement: raw.statement, evidence, confidence: raw.confidence } : null
  }
  const backed = <T extends { evidence: { turnId: string; quote: string }[] }>(list: readonly T[], path: string, about: (item: T) => string) =>
    list.flatMap((item, i) => {
      const evidence = rel.evidence(item.evidence, `${path}[${i}].evidence`, "their_side", about(item))
      return evidence.length ? [{ ...item, evidence }] : []
    })
  /** Only the learner's own turns count: a parent's "kar denge" isn't the learner's commitment (F7). */
  const talk = <T extends { turnId: string; strength: number }>(tags: readonly T[], what: string, path: string) => {
    const seen = new Set<string>()
    return tags.filter((tag) => {
      const turn = rel.turn(tag.turnId)
      if (!turn || seen.has(tag.turnId)) return false
      seen.add(tag.turnId)
      if (turn.speaker !== "learner") {
        report.fix(path, "not_learner", `The line at ${tag.turnId} was tagged as ${what}, but the learner didn't say it. Tag removed.`)
        return false
      }
      if (rel.turnedRound(tag.turnId)) {
        rel.outdated.add(tag.turnId)
        report.reject(path, "line_corrected", `The line at ${tag.turnId} was tagged as ${what}. You corrected it, and it now says ${inQuotes(turn.text)}. Tag removed.`)
        return false
      }
      if (isPoliteness(turn.text)) {
        report.fix(path, "politeness", `The line at ${tag.turnId} (${inQuotes(turn.text)}) is politeness, not ${what}. Tag removed.`)
        return false
      }
      return true
    })
  }
  /** docs/research.md: credit full strength only when an action and a time are both stated. */
  const timed = (tags: LearnerSnapshot["changeTalk"]) => tags.map((tag) => {
    if (tag.strength < 3 || (tag.kind !== "commitment" && tag.kind !== "activation") || has(TIME_WORDS, rel.turn(tag.turnId)?.text ?? "")) return tag
    report.fix("learner.changeTalk", "no_time_stated", `The line at ${tag.turnId} was tagged as a strong commitment, but no time was stated. Counted as 2 of 3.`)
    return { ...tag, strength: 2 as const }
  })
  return {
    primaryMotive: hunch(s.primaryMotive, "learner.primaryMotive"),
    hiddenFear: hunch(s.hiddenFear, "learner.hiddenFear", true),
    decisionMakers: backed(s.decisionMakers, "learner.decisionMakers", (d) => d.who),
    constraints: backed(s.constraints, "learner.constraints", (c) => c.statement),
    awarenessStage: s.awarenessStage,
    buyingSignals: rel.evidence(s.buyingSignals, "learner.buyingSignals", "their_side"),
    redFlags: rel.evidence(s.redFlags, "learner.redFlags", "their_side"),
    style: s.style && !forbiddenClaim(s.style) ? s.style : null,
    changeTalk: timed(talk(s.changeTalk, "change talk", "learner.changeTalk") as LearnerSnapshot["changeTalk"]),
    sustainTalk: talk(s.sustainTalk, "sustain talk", "learner.sustainTalk") as LearnerSnapshot["sustainTalk"],
  }
}

// ---------------------------------------------------------------- Questions and promises

/** Subjects a reply can wander off to while looking like an answer: "exam?" answered with "classes are recorded". */
const NEARBY: readonly Topic[] = ["classes", "fees", "placement", "validity"]

function checkQuestions(source: ReviewSource, rel: Relations, report: Reporter): QuestionObservation[] {
  return source.questions.flatMap((q, i): QuestionObservation[] => {
    const path = `questions[${i}]`
    const [question] = rel.said([q.question], `${path}.question`, "their_side")
    if (!question) return []
    const at = rel.at(question.turnId)
    const repeats = rel.after(rel.said(q.repeats, `${path}.repeats`, "their_side"), at, `${path}.repeats`, "a repeat of the question")
    const answerEvidence = rel.after(rel.said(q.answerEvidence, `${path}.answerEvidence`, "anyone"), at, `${path}.answerEvidence`, "the answer")
    const answers = answerEvidence.filter((e) => e.role === "counsellor").map((e) => rel.turn(e.turnId)).filter((t): t is Turn => t !== null)

    let status = q.status
    if ((status === "answered" || status === "partly_answered") && !answers.length) {
      status = possiblyUnanswered(rel.turns, at) ? "open" : "unknown"
      report.fix(path, "answer_not_shown", `The question at ${question.turnId} was marked ${q.status.replace("_", " ")}, but no later line of yours was quoted as the answer. Marked ${status}.`)
    }
    const topic = mainTopic(`${q.topic} ${question.quote}`)
    if (status === "answered" && topic && !answers.some((t) => mentionsTopic(t.text, topic))) {
      const other = NEARBY.find((n) => n !== topic && answers.some((t) => mentionsTopic(t.text, n)))
      if (other) {
        status = "partly_answered"
        report.fix(path, "answers_something_else", `The question at ${question.turnId} is about ${TOPIC_LABEL[topic]}, but the quoted answer is about ${TOPIC_LABEL[other]}. Marked partly answered.`)
      }
    }
    // Asked again after the answer, with nothing after that: the answer didn't settle it.
    const lastAnswer = Math.max(-1, ...answers.map((t) => rel.at(t.id)))
    if ((status === "answered" || status === "partly_answered") && repeats.some((r) => rel.at(r.turnId) > lastAnswer)) {
      status = "open"
      report.fix(path, "asked_again", `The question at ${question.turnId} was asked again after the quoted answer. Marked open.`)
    }
    const confirmed = q.learnerConfirmed === true && !rel.turns.slice(lastAnswer + 1, lastAnswer + 3).some((t) => t.speaker !== "counsellor" && !isQuestion(t.text)) ? null : q.learnerConfirmed
    return [{ question, topic: q.topic.trim() || (topic ? TOPIC_LABEL[topic] : "other"), repeats, answerEvidence, status, learnerConfirmed: lastAnswer < 0 ? null : confirmed }]
  })
}

const AGREES = /^\s*(?:haan|ha|ji|theek|thik|ok|okay|sure|done|bilkul|pakka|achha|yes|chalega|हाँ|ठीक|जी)(?![\p{L}\p{M}])/iu

function checkPromises(source: ReviewSource, rel: Relations, report: Reporter, callStartedAt: string | null): PromiseObservation[] {
  return source.promises.flatMap((p, i): PromiseObservation[] => {
    const path = `promises[${i}]`
    const evidence = rel.evidence(p.evidence, `${path}.evidence`, "anyone")
    const own = evidence.find((e) => e.role === p.owner)
    const basis = own ?? evidence[0]
    if (!basis) {
      report.reject(path, "promise_without_evidence", `${inQuotes(p.action)} was listed as a promise, but no line in the call backs it up.`)
      return []
    }
    if (!own && p.agreement !== "unclear" && p.agreement !== "declined") {
      // "Exam ka schedule bhi check kar dijiyega" is a request. It isn't a promise until the other side takes it on.
      report.fix(path, "request_not_promise", `${inQuotes(p.action)} was asked for at ${basis.turnId}, but ${p.owner === "counsellor" ? "you never" : "they never"} clearly agreed. Marked unclear.`)
    }
    const line = rel.turn(basis.turnId)?.text ?? ""
    const given = p.dueWords?.trim() || null
    // "chhe baje" that I corrected to "saat baje" moves the promise to seven.
    const dueWords = given && evidence.map((e) => rel.wordsNow(asSaid(given, rel.before(e.turnId)), e.turnId) ?? asSaid(given, rel.turn(e.turnId)?.text ?? "")).find((words) => words !== null)
    if (given && !dueWords) report.fix(path, "due_words_not_said", `${inQuotes(given)} wasn't said with this promise, so no due time is shown.`)
    let agreement = own || p.agreement === "declined" ? p.agreement : "unclear"
    if (own && agreement === "agreed" && !evidence.some((e) => e.role !== p.owner)) {
      const next = rel.turns[rel.at(own.turnId) + 1]
      if (!next || next.speaker === p.owner || !AGREES.test(next.text)) {
        agreement = "proposed"
        report.fix(path, "agreement_not_shown", `Nobody is quoted agreeing to ${inQuotes(p.action)}. Marked proposed.`)
      }
    }
    return [{ owner: p.owner, action: p.action, dueWords: dueWords ?? null, dueAt: resolveDue(dueWords ?? null, line, callStartedAt), agreement, evidence }]
  })
}

/**
 * The words for when, as they were said. "Kal HR se poochunga, phir shaam 6 baje" often comes back as "kal shaam 6 baje".
 * That's fine if every word is there, in order, and nothing in between names another time. The gap is shown as "…".
 */
export function asSaid(dueWords: string, line: string): string | null {
  if (quoteInText(dueWords, line)) return dueWords
  const wanted = normaliseQuote(dueWords).split(" ")
  const said = [...line.matchAll(/\S+/g)].map((m) => ({ start: m.index, end: m.index + m[0].length, word: normaliseQuote(m[0]) }))
  const text = (from: number, to: number) => line.slice(said[from]?.start, said[to]?.end).replace(/[.,!?;:]+$/, "")
  const from = (start: number): string | null => {
    const runs: { from: number; to: number }[] = []
    let at = start
    for (const word of wanted) {
      const i = said.findIndex((s, n) => n >= at && s.word === word)
      if (i < 0) return null
      const last = runs.at(-1)
      if (last && i === last.to + 1) last.to = i
      else runs.push({ from: i, to: i })
      at = i + 1
    }
    const gaps = runs.slice(1).map((run, i) => text((runs[i]?.to ?? 0) + 1, run.from - 1))
    return gaps.length <= 2 && !gaps.some((gap) => firstHit(TIME_WORDS, gap)) ? runs.map((r) => text(r.from, r.to)).join(" … ") : null
  }
  return said.map((s, i) => (s.word === wanted[0] ? from(i) : null)).find((found) => found !== null) ?? null
}

// ---------------------------------------------------------------- Coaching

function checkCoaching(source: ReviewSource, questions: readonly QuestionObservation[], rel: Relations, report: Reporter, cleanLine: (line: string | null, path: string) => string | null): Coaching {
  const c = source.coaching
  const said = factsSaid(rel.turns.map((t) => t.text))
  const keep = c.keep.map((k, i) => {
    const evidence = rel.evidence(k.evidence, `coaching.keep[${i}].evidence`, "anyone")
    return evidence.length ? { text: described(k.text, `coaching.keep[${i}]`, said, report), evidence } : null
  })
  const fix = c.fix.map((f, i) => {
    const evidence = rel.evidence(f.evidence, `coaching.fix[${i}].evidence`, "anyone")
    const betterLine = cleanLine(f.betterLine, `coaching.fix[${i}].betterLine`)
    return evidence.length && betterLine ? { text: described(f.text, `coaching.fix[${i}]`, said, report), evidence, betterLine } : null
  })
  const left = <T>(list: readonly (T | null)[]) => list.filter((x): x is T => x !== null)
  // The 30-second lines carry no quotes, so each stands only while the first point it sums up does. After that, the best point left.
  const headline = (given: string, points: readonly ({ text: string } | null)[]) => (points[0] === null ? left(points)[0]?.text ?? "" : described(given, "coaching.thirtySecond", said, report))
  return {
    keep: left(keep), fix: left(fix), practiseLine: cleanLine(c.practiseLine, "coaching.practiseLine"),
    thirtySecond: {
      strongest: headline(c.thirtySecond.strongest, keep), fix: headline(c.thirtySecond.fix, fix),
      openQuestion: questions.some((q) => q.status !== "answered" && q.status !== "withdrawn") ? c.thirtySecond.openQuestion : null,
    },
  }
}

/** Turns the review leans on. If any of these change, the review is out of date (§5.3). */
export function citedTurns(source: ReviewSource): Set<string> {
  const ids = new Set<string>()
  JSON.stringify(source, (key, value: unknown) => {
    if (key === "turnId" && typeof value === "string") ids.add(value)
    return value
  })
  return ids
}
