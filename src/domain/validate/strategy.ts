/** §7.1 for the strategist: same evidence rules, plus contact rules and honesty rules on every line it wants me to say. */
import type { ContactState, Evidence, PlanHypothesis, RedactionToken, StrategistPlan, Turn } from "../types"
import { restoreQuote } from "../packet/redact"
import { checkClaims, factsSaid } from "./claims"
import { Relations } from "./relations"
import { inQuotes, Reporter } from "./report"
import { forbiddenClaim, suggested } from "./review"

type G = { g: string; quote: string }
/** The strategist's answer after the schema check (§6.4), still with Gemini's numbers. */
export type StrategyBody = {
  read: {
    hypotheses: { kind: PlanHypothesis["kind"]; statement: string; confidence: number; evidence: G[]; contrary: G[]; alternative: string | null; tellApart: string | null }[]
    realDecision: string; whoDecides: string | null; likelyNextObjection: string | null
  }
  leverage: { caresMost: string; costOfWaitingInTheirWords: G[]; whatMakesYesEasy: string }
  frameMoments: { g: string; held: boolean; summary: string }[]
  stall: { lastTwoWay: G | null; lastClearRequest: G | null; owed: string[]; firstUnanswered: G | null; alternativeExplanation: string; noMiss: boolean }
  nextCall: { opener: string | null; firstQuestion: string | null; objectionPlan: string | null; anchor: string | null; close: string | null; avoid: string[] }
  sayDifferently: { g: string; mine: string; better: string; why: string }[]
  honestLever: boolean
  recommendation: StrategistPlan["recommendation"]
}

export type PlanContent = Pick<StrategistPlan, "read" | "leverage" | "frameMoments" | "stall" | "nextCall" | "sayDifferently" | "honestLever" | "recommendation">

/** No outreach at all: opted out, or paused with no date set, or paused until a date that hasn't come. */
export function outreachBlocked(contact: ContactState, now: number): boolean {
  if (contact.state === "opt_out") return true
  return contact.state === "pause" && !(contact.resumeAt && now >= Date.parse(contact.resumeAt))
}

export function checkStrategy(body: StrategyBody, ctx: {
  turns: readonly Turn[]
  gMap: Record<string, string>
  tokens: readonly RedactionToken[]
  contact: ContactState
  now: number
}): { plan: PlanContent; report: Reporter } {
  const report = new Reporter()
  const rel = new Relations(ctx.turns, report, (quote, turnId) => restoreQuote(quote, turnId, ctx.turns, ctx.tokens))
  const said = factsSaid(ctx.turns.map((t) => t.text))
  const t = (g: string) => ctx.gMap[g] ?? g
  const raw = (list: readonly G[]) => list.map((e) => ({ turnId: t(e.g), quote: e.quote }))
  const one = (e: G | null, path: string, whose: "counsellor" | "their_side" | "anyone"): Evidence | null => (e ? rel.one({ turnId: t(e.g), quote: e.quote }, path, whose) : null)
  const line = (text: string | null, path: string) => suggested(text, path, said, report)
  const plain = (text: string, path: string) => {
    const c = checkClaims(text, said)
    for (const u of c.unsupported) report.fix(path, "unsupported_claim", `${inQuotes(u.text)} was never said in the call. Shown as a placeholder.`)
    return c.line
  }

  const hypotheses = body.read.hypotheses.flatMap((h, i): PlanHypothesis[] => {
    const path = `read.hypotheses[${i}]`
    if (forbiddenClaim(h.statement)) {
      report.reject(path, "forbidden_claim", "Claims to read lying or a personality type. Removed.")
      return []
    }
    const quoted = rel.evidence(raw(h.evidence), `${path}.evidence`, "their_side")
    const evidence = h.kind === "fear" || h.kind === "constraint" || h.kind === "objection_next" ? rel.forWorry(h.statement, quoted, `${path}.evidence`) : quoted
    if (!evidence.length) {
      report.reject(path, "no_evidence", `The guess ${inQuotes(h.statement)} has no quote of theirs that could be found.`)
      return []
    }
    return [{ kind: h.kind, statement: h.statement, confidence: h.confidence, evidence, contrary: rel.evidence(raw(h.contrary), `${path}.contrary`, "their_side"), alternative: h.alternative, tellApart: line(h.tellApart, `${path}.tellApart`) }]
  })

  const blocked = outreachBlocked(ctx.contact, ctx.now)
  const outward = { opener: body.nextCall.opener, firstQuestion: body.nextCall.firstQuestion, objectionPlan: body.nextCall.objectionPlan, anchor: body.nextCall.anchor, close: body.nextCall.close }
  if (blocked && Object.values(outward).some((v) => v !== null)) {
    report.fix("nextCall", "contact_blocked", "The learner's contact state blocks outreach, so every line to say to them was removed.")
  }

  const plan: PlanContent = {
    read: { hypotheses, realDecision: plain(body.read.realDecision, "read.realDecision"), whoDecides: body.read.whoDecides, likelyNextObjection: body.read.likelyNextObjection },
    leverage: {
      caresMost: plain(body.leverage.caresMost, "leverage.caresMost"),
      costOfWaitingInTheirWords: rel.evidence(raw(body.leverage.costOfWaitingInTheirWords), "leverage.costOfWaitingInTheirWords", "their_side"),
      whatMakesYesEasy: plain(body.leverage.whatMakesYesEasy, "leverage.whatMakesYesEasy"),
    },
    frameMoments: body.frameMoments.filter((m) => rel.turn(t(m.g))).map((m) => ({ turnId: t(m.g), held: m.held, summary: m.summary })),
    stall: {
      lastTwoWay: one(body.stall.lastTwoWay, "stall.lastTwoWay", "anyone"),
      lastClearRequest: one(body.stall.lastClearRequest, "stall.lastClearRequest", "their_side"),
      owed: body.stall.owed.map((o) => plain(o, "stall.owed")),
      firstUnanswered: one(body.stall.firstUnanswered, "stall.firstUnanswered", "their_side"),
      alternativeExplanation: body.stall.alternativeExplanation,
      noMiss: body.stall.noMiss,
    },
    nextCall: blocked
      ? { opener: null, firstQuestion: null, objectionPlan: null, anchor: null, close: null, avoid: body.nextCall.avoid }
      : {
        opener: line(outward.opener, "nextCall.opener"), firstQuestion: line(outward.firstQuestion, "nextCall.firstQuestion"), objectionPlan: line(outward.objectionPlan, "nextCall.objectionPlan"),
        anchor: line(outward.anchor, "nextCall.anchor"), close: line(outward.close, "nextCall.close"), avoid: body.nextCall.avoid,
      },
    sayDifferently: body.sayDifferently.flatMap((s, i) => {
      const mine = rel.one({ turnId: t(s.g), quote: s.mine }, `sayDifferently[${i}].mine`, "counsellor")
      const better = line(s.better, `sayDifferently[${i}].better`)
      return mine && better ? [{ turnId: mine.turnId, mine: mine.quote, better, why: s.why }] : []
    }),
    honestLever: body.honestLever,
    recommendation: body.recommendation,
  }
  if (!plan.honestLever && plan.recommendation === "push_forward") {
    plan.recommendation = "nurture"
    report.fix("recommendation", "no_lever", "It says there's no honest lever but recommends pushing forward. Changed to nurture.")
  }
  return { plan, report }
}

/** For the report shown to me: a plan with nothing left in it isn't a plan. */
export const planIsEmpty = (plan: PlanContent) => !plan.read.hypotheses.length && !plan.sayDifferently.length && Object.values(plan.nextCall).every((v) => v === null || (Array.isArray(v) && !v.length))
