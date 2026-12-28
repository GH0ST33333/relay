/**
 * Part 9. Pure arithmetic on stored ratings, my verdicts and a rubric version. It is never given an outcome, so two calls
 * with the same evidence always score the same, whatever happened afterwards (§11.6).
 */
import type {
  AxisScore, CallPurpose, ComputedScores, Criterion, CriterionRating, Family, FlagCode, FlagState, IntegrityFlag, IntegrityStatus,
  PenaltyLine, RatingStatus, Rubric, SkillBar, Transcript,
} from "./types"

export type Row = { weight: number; status: RatingStatus; rating: number | null }
export type Ready = { rolesOk: boolean; recordOk: boolean }
type Limits = { minRated: number; minCoverage: number }

export const DEFAULT_LIMITS: Limits = { minRated: 4, minCoverage: 0.7 }

/** §9.2, ported from the reference function. A null score means "not enough evidence", never zero. */
export function quality(rows: readonly Row[], ready: Ready, limits: Limits = DEFAULT_LIMITS): { score: number | null; coverage: number | null; rated: number; applicable: number } {
  let applicable = 0
  let known = 0
  let points = 0
  let rated = 0
  let open = 0
  for (const { weight, status, rating } of rows) {
    if (!Number.isInteger(weight) || weight <= 0) throw new Error("Invalid weight")
    if (status !== "rated" && status !== "unknown" && status !== "na") throw new Error("Invalid state")
    if (status !== "rated" && rating !== null) throw new Error("Unsupported rating")
    if (status === "na") continue
    applicable += weight
    open++
    if (status === "unknown") continue
    if (rating === null || !Number.isInteger(rating) || rating < 0 || rating > 4) throw new Error("Invalid rating")
    known += weight
    points += weight * rating
    rated++
  }
  // Whole-number comparison, as in the reference (10 × known ≥ 7 × applicable): 0.7 isn't exact in floating point.
  const covered = 1000 * known >= Math.round(1000 * limits.minCoverage) * applicable
  const usable = ready.rolesOk && ready.recordOk && rated >= limits.minRated && covered && known > 0
  return { score: usable ? (100 * points) / (4 * known) : null, coverage: applicable ? known / applicable : null, rated, applicable: open }
}

/** Speakers confirmed by me, or labelled with high confidence on at least 90% of turns. */
export function rolesOk(t: Pick<Transcript, "speakerConfirmed" | "turns">): boolean {
  if (t.speakerConfirmed) return true
  const sure = t.turns.filter((turn) => turn.speakerConfidence === "high" && turn.speaker !== "unknown").length
  return t.turns.length > 0 && 10 * sure >= 9 * t.turns.length
}

/** The whole call was transcribed, or at least 80% of the recording was. */
export const recordOk = (t: Pick<Transcript, "coverage" | "heard">) => t.coverage === "full" || (t.heard.ratio !== null && t.heard.ratio >= 0.8)

/** What counts for a criterion: my rating if I gave one, then purpose, then the landed gate. */
export function effective(c: Criterion, r: CriterionRating | undefined, purpose: CallPurpose, landedCap: number): { status: RatingStatus; rating: number | null; capped: boolean } {
  if (!c.appliesTo.includes(purpose)) return { status: "na", rating: null, capped: false }
  if (r?.myOverride) return { status: r.myOverride.status, rating: r.myOverride.status === "rated" ? r.myOverride.rating : null, capped: false }
  if (!r) return { status: "unknown", rating: null, capped: false }
  if (r.status !== "rated" || r.rating === null) return { status: r.status === "rated" ? "unknown" : r.status, rating: null, capped: false }
  const capped = c.axis === "B" && r.landed === false && r.rating > landedCap
  return { status: "rated", rating: capped ? landedCap : r.rating, capped }
}

// ---------------------------------------------------------------- Penalties (§9.3)

/** The criterion a penalty flag is really about. If that criterion already took the hit, the flag takes nothing more. */
const OWN_CRITERION: Partial<Record<FlagCode, string>> = {
  contradiction: "B.acknowledge_ask_reframe",
  close_over_hesitation: "B.hesitation_check",
  barnum_flattery: "B.tentative_label",
  silence_as_consent: "B.learner_voiced_plan",
}

const turnsOf = (f: IntegrityFlag) => [...new Set(f.evidence.map((e) => e.turnId))]

export function penaltyLines(flags: readonly IntegrityFlag[], ratings: readonly CriterionRating[], purpose: CallPurpose, rubric: Rubric): PenaltyLine[] {
  const lines: PenaltyLine[] = flags.filter((f) => f.severity === "penalty" && f.state === "confirmed").map((f) => {
    const own = rubric.criteria.find((c) => c.id === OWN_CRITERION[f.code])
    const rating = own && ratings.find((r) => r.criterionId === own.id)
    const now = own && effective(own, rating, purpose, rubric.landedCap)
    const turns = turnsOf(f)
    const counted = now?.status === "rated" && (now.rating ?? 4) <= 1 && rating?.evidence.some((e) => turns.includes(e.turnId))
    const { label, penaltyPoints = 0 } = rubric.integrity.flags[f.code]
    return { flagId: f.id, code: f.code, label, points: counted ? 0 : penaltyPoints, turnIds: turns, why: counted ? `Already counted in "${own?.name}"` : null }
  })

  // One moment takes one deduction: the biggest that applies. The sort keeps ties in their original order.
  const kept: PenaltyLine[] = []
  for (const line of [...lines].sort((a, b) => b.points - a.points)) {
    if (!line.points) continue
    const same = kept.find((k) => k.turnIds.some((t) => line.turnIds.includes(t)))
    if (same) Object.assign(line, { points: 0, why: `Same moment as "${same.label}"` })
    else kept.push(line)
  }

  let left = rubric.integrity.maxPenaltyPerCall
  for (const line of lines) {
    if (line.points > left) Object.assign(line, { points: left, why: `Limited to ${rubric.integrity.maxPenaltyPerCall} points a call` })
    left -= line.points
  }
  return lines
}

// ---------------------------------------------------------------- Integrity (§9.4)

const UNDECIDED: readonly FlagState[] = ["candidate", "needs_audio_check", "needs_source"]
export const isUndecided = (f: Pick<IntegrityFlag, "state">) => UNDECIDED.includes(f.state)

export function integrityStatus(flags: readonly IntegrityFlag[]): { status: IntegrityStatus; pendingHardFlags: number } {
  const confirmed = (severity: IntegrityFlag["severity"]) => flags.some((f) => f.severity === severity && f.state === "confirmed")
  const pendingHardFlags = flags.filter((f) => f.severity === "hard" && isUndecided(f)).length
  const status: IntegrityStatus = confirmed("hard") ? "flagged" : pendingHardFlags ? "pending" : confirmed("penalty") ? "penalties"
    : flags.some((f) => f.severity === "review" && f.state !== "dismissed" && f.state !== "superseded" && f.state !== "disputed") ? "review" : "clean"
  return { status, pendingHardFlags }
}

// ---------------------------------------------------------------- Everything together

const SKILLS: Record<SkillBar, string[]> = {
  discovery: ["A.discovery"],
  value: ["A.fit_value", "B.true_anchor"],
  objection: ["A.objection_handling", "B.acknowledge_ask_reframe"],
  next_steps: ["A.next_step", "B.learner_voiced_plan"],
}

export type ScoreInput = { purpose: CallPurpose; ratings: readonly CriterionRating[]; flags: readonly IntegrityFlag[] } & Ready

export function computeScores(input: ScoreInput, rubric: Rubric): ComputedScores {
  const { purpose, ratings, flags } = input
  const rowsFor = (keep: (c: Criterion) => boolean): Row[] =>
    rubric.criteria.filter(keep).map((c) => {
      const { status, rating } = effective(c, ratings.find((r) => r.criterionId === c.id), purpose, rubric.landedCap)
      return { weight: c.weight, status, rating }
    })
  const { minRated, minCoverage, subscoreMinRated, subscoreMinCoverage } = rubric.coverage
  const A: AxisScore = quality(rowsFor((c) => c.axis === "A"), input, { minRated, minCoverage })
  const B: AxisScore = quality(rowsFor((c) => c.axis === "B"), input, { minRated, minCoverage })
  const family = (f: Family) => quality(rowsFor((c) => c.family === f), input, { minRated: subscoreMinRated, minCoverage: subscoreMinCoverage })

  const penalties = penaltyLines(flags, ratings, purpose, rubric)
  const adjustedB = B.score === null ? null : Math.max(0, B.score - penalties.reduce((sum, p) => sum + p.points, 0))
  const { status, pendingHardFlags } = integrityStatus(flags)
  const blend = A.score === null || adjustedB === null || pendingHardFlags ? null : rubric.axisWeights.A * A.score + rubric.axisWeights.B * adjustedB
  const cap = rubric.integrity.hardFlagCap
  // The cap works on the exact value, and rounding happens once, at the end.
  const capped = blend !== null && status === "flagged" && blend > cap

  // Four bars across a call that was only partly heard, or whose speakers aren't settled, would look like totals.
  const skill = (ids: string[]) => {
    if (!input.rolesOk || !input.recordOk) return null
    const values = ids.flatMap((id) => {
      const c = rubric.criteria.find((x) => x.id === id)
      const e = c && effective(c, ratings.find((r) => r.criterionId === id), purpose, rubric.landedCap)
      return e?.status === "rated" && e.rating !== null ? [e.rating * 25] : []
    })
    return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null
  }

  return {
    rubricVersion: rubric.version,
    A, B, adjustedB,
    read: family("read"), steer: family("steer"), commit: family("commit"),
    skills: { discovery: skill(SKILLS.discovery), value: skill(SKILLS.value), objection: skill(SKILLS.objection), next_steps: skill(SKILLS.next_steps) },
    penalties, integrity: status, pendingHardFlags, blend,
    callScore: blend === null ? null : Math.round(capped ? cap : blend),
    capped,
    notes: explain(input, A, B, pendingHardFlags, minRated, minCoverage),
  }
}

/** Why a number is missing, in words I can act on. */
function explain(input: ScoreInput, A: AxisScore, B: AxisScore, pending: number, minRated: number, minCoverage: number): string[] {
  const notes: string[] = []
  if (!input.rolesOk) notes.push("Confirm who is speaking to see scores.")
  if (!input.recordOk) notes.push("Too little of the call was transcribed for a score. The findings below still stand.")
  if (input.rolesOk && input.recordOk) {
    for (const [label, axis] of [["Counselling", A], ["Influence", B]] as const) {
      if (axis.score !== null) continue
      if (!axis.applicable) notes.push(`${label}: nothing in the rubric applies to this kind of call.`)
      else if (axis.rated < minRated) notes.push(`${label}: not enough evidence for a score. ${axis.rated} of ${axis.applicable} criteria could be rated; it needs ${minRated}.`)
      else notes.push(`${label}: not enough evidence for a score. The rated criteria cover ${Math.round(100 * (axis.coverage ?? 0))}% of the weight; it needs ${Math.round(100 * minCoverage)}%.`)
    }
  }
  if (pending) notes.push(`Call score withheld: ${pending === 1 ? "one possible hard flag needs" : `${pending} possible hard flags need`} your decision.`)
  return notes
}

/** Green, amber or red, from the rubric's own bands. */
export const band = (score: number, rubric: Rubric): "green" | "amber" | "red" => (score >= rubric.bands.green ? "green" : score >= rubric.bands.amber ? "amber" : "red")
