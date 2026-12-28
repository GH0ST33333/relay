/**
 * What still stands of a strategy after I correct the transcript it was built on. A small fix leaves it standing, with my
 * words in its quotes. What a fix turned round is set aside: "EMI ka issue hai" → "nahi hai" takes the EMI guess and the
 * lines built on it, and nothing else (F11). Worked out on every read and never saved, so undoing a fix brings it all back.
 */
import { negations } from "./detect/lexicon"
import { dismissedTopics, keywords, mainTopic, overlap, topicsIn, type Topic } from "./detect/topics"
import { fingerprint } from "./review"
import type { Evidence, PlanHypothesis, StrategistPlan, Transcript, Turn } from "./types"
import { WORRY_KINDS } from "./types"
import { checkClaims, factsSaid } from "./validate/claims"
import { changedParts, followQuote, isSmallFix } from "./validate/linefix"

type Line = "opener" | "firstQuestion" | "objectionPlan" | "anchor" | "close"
export type StrategyPart = Line | "guess" | "avoid" | "realDecision" | "whoDecides" | "likelyNextObjection" | "caresMost" | "whatMakesYesEasy" | "alternativeExplanation" | "better"

export type Strategy = {
  callId: string
  /** Why none of its advice can be used: I changed who said a line it quotes, or rewrote one. */
  withdrawn: "speaker" | "rewritten" | null
  /** What I fixed since it was written: each changed thought, in the old words and the new. */
  fixes: { turnId: string; parts: { was: string; now: string }[] }[]
  /** What the fixes took with them. Shown as set aside, and never used in a brief. */
  setAside: { part: StrategyPart; text: string }[]
  read: { hypotheses: PlanHypothesis[]; realDecision: string | null; whoDecides: string | null; likelyNextObjection: string | null }
  leverage: { caresMost: string | null; costOfWaitingInTheirWords: Evidence[]; whatMakesYesEasy: string | null }
  frameMoments: StrategistPlan["frameMoments"]
  stall: Omit<StrategistPlan["stall"], "alternativeExplanation"> & { alternativeExplanation: string | null }
  nextCall: StrategistPlan["nextCall"]
  sayDifferently: StrategistPlan["sayDifferently"]
  honestLever: boolean
  recommendation: StrategistPlan["recommendation"] | null
}

/** Every line a strategy quotes or points at. */
export function citedLines(plan: Pick<StrategistPlan, "read" | "leverage" | "frameMoments" | "stall" | "sayDifferently">): Set<string> {
  const { read, leverage, frameMoments, stall, sayDifferently } = plan
  const quoted = [...read.hypotheses.flatMap((h) => [...h.evidence, ...h.contrary]), ...leverage.costOfWaitingInTheirWords, stall.lastTwoWay, stall.lastClearRequest, stall.firstUnanswered, ...frameMoments, ...sayDifferently]
  return new Set(quoted.flatMap((e) => (e ? [e.turnId] : [])))
}

type Part = { was: string; now: string }
type Change = { id: string; was: Turn; now: Turn; parts: Part[] }

const without = (list: readonly Topic[], those: readonly Topic[]) => list.filter((t) => !those.includes(t))
const theirs = (t: Turn) => t.speaker !== "counsellor"
/** A "nahi" came or went. */
const flipped = (p: Part) => negations(p.was) !== negations(p.now)

/**
 * The subjects a fix turned round. "EMI ka issue hai" → "nahi hai" settles fees, and the other way reopens them. Only their
 * own words can do that: what I said about payments doesn't change what worries them.
 */
function turnedRound(changes: readonly Change[]): { settled: Topic[]; reopened: Topic[] } {
  const lines = changes.filter((c) => theirs(c.now) && c.parts.some(flipped))
  const about = lines.flatMap((c) => c.parts.filter(flipped).flatMap((p) => [mainTopic(p.was), mainTopic(p.now)])).filter((t) => t !== null)
  const dismissed = lines.map((c) => ({ was: dismissedTopics(c.was.text), now: dismissedTopics(c.now.text) }))
  const settled = dismissed.flatMap((d) => without(d.now, d.was))
  return { settled, reopened: without([...about, ...dismissed.flatMap((d) => without(d.was, d.now))], settled) }
}

/** `built` is the revision the strategy was written from. Without it, only the lines that haven't changed can be trusted. */
export function standingStrategy(plan: StrategistPlan, built: Pick<Transcript, "turns"> | null, transcript: Pick<Transcript, "turns">): Strategy {
  const { callId, read, leverage, frameMoments, stall, nextCall, sayDifferently, honestLever, recommendation } = plan
  const whole: Strategy = { callId, withdrawn: null, fixes: [], setAside: [], read, leverage, frameMoments, stall, nextCall, sayDifferently, honestLever, recommendation }
  const now = new Map(transcript.turns.map((t) => [t.id, t]))
  const was = new Map((built?.turns ?? transcript.turns.filter((t) => plan.judged[t.id] === fingerprint(t))).map((t) => [t.id, t]))
  const cited = citedLines(plan)
  const missing = [...cited].some((id) => !was.has(id) || !now.has(id))
  const changes = transcript.turns.flatMap((t): Change[] => {
    const old = was.get(t.id)
    return old && fingerprint(old) !== fingerprint(t) ? [{ id: t.id, was: old, now: t, parts: changedParts(old.text, t.text) }] : []
  })
  if (!missing && !changes.length) return whole

  // --- Its quotes, in the words as they are now.
  const follow = (e: { turnId: string; quote: string }): (Part & { evidence: Evidence }) | null => {
    const [old, line] = [was.get(e.turnId), now.get(e.turnId)]
    if (!old || !line || line.speaker === "unknown" || theirs(old) !== theirs(line)) return null
    const found = old.text === line.text ? { quote: e.quote, was: line.text, now: line.text } : followQuote(e.quote, old.text, line.text)
    return found && { was: found.was, now: found.now, evidence: { turnId: e.turnId, quote: found.quote, role: line.speaker } }
  }
  /** Still says what it was quoted for: no "nahi" came or went, and it's still about the same thing. */
  const still = (e: { turnId: string; quote: string }, subject: Topic | null = null): Evidence[] => {
    const f = follow(e)
    const strayed = f !== null && subject !== null && topicsIn(f.was).includes(subject) && !topicsIn(f.now).includes(subject)
    return f && !flipped(f) && !strayed ? [f.evidence] : []
  }
  const point = (e: Evidence | null) => (e ? follow(e)?.evidence ?? null : null)

  // --- Its guesses. One with no quote left has nothing to stand on.
  const guesses = read.hypotheses.map((h): PlanHypothesis => {
    const subject = mainTopic(h.statement)
    const denied = (e: Evidence) => WORRY_KINDS.includes(h.kind) && subject !== null && dismissedTopics(now.get(e.turnId)?.text ?? "").includes(subject)
    return { ...h, evidence: h.evidence.flatMap((e) => still(e, subject)).filter((e) => !denied(e)), contrary: h.contrary.flatMap((e) => still(e, subject)) }
  })
  const kept = guesses.filter((h) => h.evidence.length)
  const gone = guesses.filter((h) => !h.evidence.length)

  const quoted = changes.filter((c) => cited.has(c.id))
  const respoken = quoted.some((c) => c.was.speaker !== c.now.speaker)
  if (respoken || missing || quoted.some((c) => !isSmallFix(c.was.text, c.now.text))) {
    return {
      ...whole, withdrawn: respoken ? "speaker" : "rewritten", recommendation: null, frameMoments: [], sayDifferently: [], read: { hypotheses: kept, realDecision: null, whoDecides: null, likelyNextObjection: null },
      leverage: { caresMost: null, costOfWaitingInTheirWords: [], whatMakesYesEasy: null }, nextCall: { opener: null, firstQuestion: null, objectionPlan: null, anchor: null, close: null, avoid: [] },
      stall: { ...stall, lastTwoWay: null, lastClearRequest: null, firstUnanswered: null, owed: [], alternativeExplanation: null },
    }
  }

  // --- Its lines. They carry no quotes, so what a line is about decides whether it went with a guess.
  const { settled, reopened } = turnedRound(changes)
  const stands = (t: Topic) => kept.some((h) => topicsIn(h.statement).includes(t) && h.evidence.some((e) => !topicsIn(e.quote).length || topicsIn(e.quote).includes(t)))
  const off = new Set([...settled, ...[...gone.map((h) => mainTopic(h.statement)), ...reopened].filter((t) => t !== null && !stands(t))])
  const clear = (text: string) => !topicsIn(text).some((t) => off.has(t))
  /** "Monthly kitna comfortable rahega?" names no subject. It goes with the main guess, or with one whose words it shares. */
  const mainGone = gone.some((h) => read.hypotheses.every((x) => x.confidence <= h.confidence))
  const goneWords = gone.flatMap((h) => keywords(`${h.statement} ${h.tellApart ?? ""}`))
  const fits = (text: string) => (topicsIn(text).length ? clear(text) : !mainGone && overlap(keywords(text), goneWords) === 0)
  const stillToAvoid = (text: string) => !topicsIn(text).some((t) => reopened.includes(t))

  const said = factsSaid(transcript.turns.map((t) => t.text))
  /** An amount or date I corrected is no longer one that was said (§7.1.5). */
  const facts = (text: string) => checkClaims(text, said).line
  const setAside: Strategy["setAside"] = gone.map((h) => ({ part: "guess", text: h.statement }))
  const keep = (part: StrategyPart, text: string | null, ok: (text: string) => boolean = fits): string | null => {
    if (text === null) return null
    if (ok(text)) return facts(text)
    setAside.push({ part, text })
    return null
  }

  const standing: Strategy = {
    ...whole, setAside, recommendation: mainGone ? null : recommendation,
    nextCall: {
      opener: keep("opener", nextCall.opener), firstQuestion: keep("firstQuestion", nextCall.firstQuestion), objectionPlan: keep("objectionPlan", nextCall.objectionPlan),
      anchor: keep("anchor", nextCall.anchor), close: keep("close", nextCall.close), avoid: nextCall.avoid.flatMap((a) => keep("avoid", a, stillToAvoid) ?? []),
    },
    read: {
      hypotheses: kept.map((h) => ({ ...h, tellApart: h.tellApart && facts(h.tellApart) })), realDecision: keep("realDecision", read.realDecision),
      whoDecides: keep("whoDecides", read.whoDecides, clear), likelyNextObjection: keep("likelyNextObjection", read.likelyNextObjection),
    },
    leverage: { caresMost: keep("caresMost", leverage.caresMost), costOfWaitingInTheirWords: leverage.costOfWaitingInTheirWords.flatMap((e) => still(e)), whatMakesYesEasy: keep("whatMakesYesEasy", leverage.whatMakesYesEasy) },
    frameMoments: frameMoments.filter((m) => !changes.some((c) => c.id === m.turnId && c.parts.some(flipped))),
    stall: {
      ...stall, lastTwoWay: point(stall.lastTwoWay), lastClearRequest: point(stall.lastClearRequest), firstUnanswered: point(stall.firstUnanswered), owed: stall.owed.map(facts),
      alternativeExplanation: keep("alternativeExplanation", stall.alternativeExplanation, clear),
    },
    sayDifferently: sayDifferently.flatMap((s) => {
      const [mine] = still({ turnId: s.turnId, quote: s.mine })
      const better = keep("better", s.better, (text) => mine !== undefined && clear(text))
      return mine && better ? [{ ...s, mine: mine.quote, better }] : []
    }),
  }
  // The strategy read the whole call, so a "nahi" that came or went is worth knowing about even where it quotes nothing.
  const shown = changes.filter((c) => c.parts.length && (cited.has(c.id) || c.parts.some(flipped)))
  return { ...standing, fixes: shown.map((c) => ({ turnId: c.id, parts: c.parts })) }
}
