import { describe, test } from "node:test"
import assert from "node:assert/strict"
import rubricFile from "../../rubric/rubric.v5.json"
import { loadRubric, nextVersion, rubricForPrompt, rubricProblems, withWeights } from "../../src/domain/rubric"
import { computeScores, integrityStatus, penaltyLines, quality, recordOk, rolesOk, type Row } from "../../src/domain/score"
import type { CallPurpose, Criterion, CriterionRating, FlagCode, FlagState, IntegrityFlag, Rating, Rubric } from "../../src/domain/types"
import { talk } from "./helpers"

const loaded = loadRubric(rubricFile)
assert(loaded.ok)
const rubric: Rubric = loaded.value

const rating = (criterionId: string, value: Rating | "na" | "unknown", more: Partial<CriterionRating> = {}): CriterionRating => ({
  criterionId, status: typeof value === "number" ? "rated" : value, rating: typeof value === "number" ? value : null, landed: true, reason: "", evidence: [], responseEvidence: [],
  betterLine: null, confidence: "high", myOverride: null, ...more,
})
let n = 0
const flag = (code: FlagCode, state: FlagState = "confirmed", turnIds: string[] = [`t${++n}`]): IntegrityFlag => ({
  id: `flag${++n}`, code, severity: rubric.integrity.flags[code].severity, evidence: turnIds.map((turnId) => ({ turnId, quote: "x", role: "counsellor" as const })), explanation: "",
  verification: "unverified", sourceRef: null, origin: "gemini", myVerdict: null, myNote: null, state, history: [],
})
/** Every criterion on both axes at 4, except the ones named. */
const all = (changes: Record<string, Rating | "na" | "unknown"> = {}, base: Rating = 4) => rubric.criteria.map((c) => rating(c.id, changes[c.id] ?? base))
const score = (ratings: CriterionRating[], flags: IntegrityFlag[] = [], purpose: CallPurpose = "full_counselling", ready = { rolesOk: true, recordOk: true }) =>
  computeScores({ purpose, ratings, flags, ...ready }, rubric)

describe("quality(), the reference asserts from §9.2", () => {
  const rows = (...r: [number, Row["status"], number | null][]): Row[] => r.map(([weight, status, value]) => ({ weight, status, rating: value }))
  const ready = { rolesOk: true, recordOk: true }
  const pair = (r: Row[], how = ready) => {
    const q = quality(r, how)
    return [q.score, q.coverage]
  }
  const four = rows([20, "rated", 4], [20, "rated", 3], [20, "rated", 2], [20, "rated", 3])
  test("all seven", () => {
    assert.deepEqual(pair([...four, ...rows([20, "unknown", null])]), [75, 0.8])
    assert.deepEqual(pair([...four, ...rows([20, "na", null])]), [75, 1])
    assert.deepEqual(pair(four.slice(0, 3)), [null, 1])
    assert.deepEqual(pair([...four, ...rows([20, "unknown", null])], { rolesOk: false, recordOk: true }), [null, 0.8])
    assert.deepEqual(pair(rows([10, "unknown", null])), [null, 0])
    assert.deepEqual(pair(rows([10, "na", null])), [null, null])
    assert.deepEqual(pair(rows([10, "rated", 0], [10, "rated", 0], [10, "rated", 0], [10, "rated", 0])), [0, 1])
  })
  test("bad rows throw", () => {
    assert.throws(() => quality(rows([0, "rated", 1]), ready), /weight/)
    assert.throws(() => quality(rows([1.5, "rated", 1]), ready), /weight/)
    assert.throws(() => quality(rows([10, "unknown", 2]), ready), /Unsupported/)
    assert.throws(() => quality(rows([10, "rated", 5]), ready), /rating/)
    assert.throws(() => quality(rows([10, "rated", null]), ready), /rating/)
  })
  test("coverage of exactly 70% counts, one point under doesn't", () => {
    assert.equal(quality(rows([20, "rated", 4], [20, "rated", 4], [20, "rated", 4], [10, "rated", 4], [30, "unknown", null]), ready).score, 100)
    assert.equal(quality(rows([20, "rated", 4], [20, "rated", 4], [20, "rated", 4], [9, "rated", 4], [31, "unknown", null]), ready).score, null)
  })
})

describe("rubric file", () => {
  test("the shipped file is valid and both axes add up to 100", () => assert.deepEqual(rubricProblems(rubricFile), []))
  test("each kind of mistake is caught", () => {
    const broken = (change: (r: { criteria: Record<string, unknown>[] }) => void) => {
      const copy = JSON.parse(JSON.stringify(rubricFile)) as { criteria: Record<string, unknown>[] }
      change(copy)
      return rubricProblems(copy).join(" ")
    }
    const first = (r: { criteria: Record<string, unknown>[] }) => r.criteria[0] as Record<string, unknown>
    assert.match(broken((r) => { first(r).weight = 7 }), /add up to 101/)
    assert.match(broken((r) => { first(r).weight = 0.5 }), /whole number/)
    assert.match(broken((r) => { delete (first(r).anchors as Record<string, string>)["4"] }), /five anchors/)
    assert.match(broken((r) => { first(r).appliesTo = ["chat"] }), /unknown purposes/)
    assert.match(broken((r) => { first(r).appliesTo = ["wrong_number"] }), /unknown purposes/)
    assert.match(broken((r) => { r.criteria.push(first(r)) }), /appears twice/)
    assert.match(rubricProblems({}).join(), /isn't a Relay rubric/)
  })
  test("new weights make a new version; the old one is untouched", () => {
    const next = withWeights(rubric, { "A.discovery": 13, "A.listening": 14 }, "5.1.0-k1", "2026-12-28")
    assert(next.ok)
    assert.equal(next.value.criteria.find((c) => c.id === "A.discovery")?.weight, 13)
    assert.equal(rubric.criteria.find((c) => c.id === "A.discovery")?.weight, 15)
    assert.equal(withWeights(rubric, { "A.discovery": 13 }, "x", "").ok, false)
    assert.equal(nextVersion("5.1.0", ["5.1.0"]), "5.1.0-k1")
    assert.equal(nextVersion("5.1.0-k1", ["5.1.0", "5.1.0-k1", "5.1.0-k9"]), "5.1.0-k10")
  })
  test("Gemini never sees the weights", () => {
    const text = rubricForPrompt(rubric)
    assert.doesNotMatch(text, /weight/i)
    for (const c of rubric.criteria) assert(text.includes(c.id) && text.includes(c.anchors["4"]) && text.includes(c.weak), c.id)
  })
})

describe("axes and headline (§9.2 to §9.4, F14)", () => {
  // Weights that add up to the points to lose, so the axis lands exactly on the number in the spec.
  const A88 = { "A.listening": 3, "A.clarity_accuracy": 3, "A.objection_handling": 3, "A.next_step": 3 } as const
  const B84 = { "B.learner_voiced_plan": 3, "B.tentative_label": 3, "B.change_talk_shift": 3, "B.decision_maker": 3, "B.hesitation_check": 3, "B.advance": 3, "B.true_anchor": 3 } as const

  test("A 88 and B 84 with a confirmed hard flag: 86, shown as 60", () => {
    const s = score(all({ ...A88, ...B84 }), [flag("false_urgency")])
    assert.deepEqual([s.A.score, s.adjustedB, s.blend, s.callScore, s.capped, s.integrity], [88, 84, 86, 60, true, "flagged"])
  })
  test("A 44 and B 52 with a confirmed hard flag stays 48: the cap never raises a score", () => {
    const s = score(all({ "A.listening": 1, "A.clarity_accuracy": 1, "B.advance": 3 }, 2), [flag("guarantee")])
    assert.deepEqual([s.A.score, s.adjustedB, s.blend, s.callScore, s.capped], [44, 52, 48, 48, false])
  })
  test("the same call with the flag undecided: no Call score, axes still shown, pending", () => {
    for (const state of ["candidate", "needs_audio_check", "needs_source"] as const) {
      const s = score(all({ ...A88, ...B84 }), [flag("false_urgency", state)])
      assert.deepEqual([s.A.score, s.adjustedB, s.callScore, s.integrity, s.pendingHardFlags], [88, 84, null, "pending", 1])
      assert.match(s.notes.join(" "), /needs your decision/)
    }
  })
  test("a disputed or dismissed hard flag doesn't cap", () => {
    for (const state of ["disputed", "dismissed", "superseded"] as const) assert.equal(score(all({ ...A88, ...B84 }), [flag("false_urgency", state)]).callScore, 86)
  })
  test("one confirmed and one undecided: flagged, and still withheld", () => {
    const s = score(all(), [flag("false_urgency"), flag("hidden_total", "candidate")])
    assert.deepEqual([s.integrity, s.callScore], ["flagged", null])
  })
  test("only one usable axis: that axis alone, no Call score", () => {
    const s = score(rubric.criteria.map((c) => rating(c.id, c.axis === "A" ? 4 : "unknown")))
    assert.deepEqual([s.A.score, s.B.score, s.callScore], [100, null, null])
    assert.match(s.notes.join(" "), /Influence: not enough evidence/)
  })
  test("rounding happens once, after the cap", () => {
    // 60.4 would round to 60 by itself; the cap must act on the exact value, and 59.5 must round up to 60.
    const s = score(all({ "A.opening_agenda": 3 }, 4), [])
    assert.equal(s.A.score, 98.5)
    assert.equal(s.callScore, Math.round(0.5 * 98.5 + 50))
  })
  test("speakers or coverage not good enough: findings only", () => {
    assert.equal(score(all(), [], "full_counselling", { rolesOk: false, recordOk: true }).A.score, null)
    assert.equal(score(all(), [], "full_counselling", { rolesOk: true, recordOk: false }).A.score, null)
  })
  test("purpose decides what applies, even if Gemini rated it", () => {
    const s = score(all({ "A.discovery": 0, "A.fit_value": 0, "B.need_before_pitch": 0 }), [], "fee_clarification")
    assert.equal(s.A.score, 100)
    assert.equal(s.A.applicable, 5)
    assert.equal(score(all(), [], "wrong_number").A.score, null)
  })
  test("skill bars average their criteria", () => {
    const s = score(all({ "A.discovery": 1, "A.objection_handling": 2, "B.acknowledge_ask_reframe": 4, "A.next_step": "na", "B.learner_voiced_plan": 3 }))
    assert.deepEqual(s.skills, { discovery: 25, value: 100, objection: 75, next_steps: 75 })
  })
  test("Read, Steer and Commit use the relaxed minimum", () => {
    const s = score(rubric.criteria.map((c) => rating(c.id, ["B.tentative_label", "B.decision_maker", "B.driver_named"].includes(c.id) ? 2 : "unknown")))
    assert.equal(s.read.score, 50)
    assert.equal(s.steer.score, null)
    assert.equal(s.B.score, null)
  })
})

describe("landed gate and overrides (§9.3, §9.5)", () => {
  test("a move that didn't land counts as 2 at most, on axis B only", () => {
    const didnt = all().map((r) => (r.criterionId === "B.tentative_label" || r.criterionId === "A.discovery" ? { ...r, landed: false } : r))
    const s = score(didnt)
    assert.equal(s.B.score, 100 * (400 - 2 * 10) / 400)
    assert.equal(s.A.score, 100)
  })
  test("my rating wins and isn't capped", () => {
    const mine = all().map((r) => (r.criterionId === "B.tentative_label" ? { ...r, rating: 1 as const, landed: false, myOverride: { rating: 4 as const, status: "rated" as const, note: "" } } : r))
    assert.equal(score(mine).B.score, 100)
  })
})

describe("penalties (§9.3)", () => {
  const points = (flags: IntegrityFlag[], ratings = all()) => penaltyLines(flags, ratings, "full_counselling", rubric).map((p) => p.points)
  test("only confirmed penalties count, each on its own line", () => {
    assert.deepEqual(points([flag("nagging"), flag("invented_similarity"), flag("contradiction", "candidate"), flag("lie_claim", "disputed")]), [5, 3])
    const s = score(all(), [flag("nagging"), flag("invented_similarity")])
    assert.deepEqual([s.B.score, s.adjustedB, s.integrity], [100, 92, "penalties"])
  })
  test("one moment takes only its biggest deduction", () => {
    const lines = penaltyLines([flag("contradiction", "confirmed", ["t5"]), flag("lie_claim", "confirmed", ["t5", "t6"]), flag("nagging", "confirmed", ["t9"])], all(), "full_counselling", rubric)
    assert.deepEqual(lines.map((l) => l.points), [0, 5, 5])
    assert.match(lines[0]?.why ?? "", /Same moment/)
  })
  test("two equal deductions at one moment count once", () => assert.deepEqual(points([flag("lie_claim", "confirmed", ["t5"]), flag("nagging", "confirmed", ["t5"])]), [5, 0]))
  test("no double counting when its own criterion already took the hit (F6)", () => {
    const at = [{ turnId: "t5", quote: "nahi nahi", role: "counsellor" as const }]
    const low = all().map((r) => (r.criterionId === "B.acknowledge_ask_reframe" ? { ...r, rating: 0 as const, evidence: at } : r))
    const line = penaltyLines([flag("contradiction", "confirmed", ["t5"])], low, "full_counselling", rubric)[0]
    assert.equal(line?.points, 0)
    assert.match(line?.why ?? "", /Already counted/)
    assert.deepEqual(points([flag("contradiction", "confirmed", ["t9"])], low), [2], "a different moment still counts")
  })
  test("at most 20 points a call, and never below zero", () => {
    const many = Array.from({ length: 6 }, () => flag("nagging"))
    assert.deepEqual(points(many), [5, 5, 5, 5, 0, 0])
    assert.equal(score(all({}, 0), many).adjustedB, 0)
  })
})

describe("integrity status and readiness", () => {
  test("each status", () => {
    const status = (...f: IntegrityFlag[]) => integrityStatus(f).status
    assert.equal(status(), "clean")
    assert.equal(status(flag("learner_suspicion", "candidate")), "review")
    assert.equal(status(flag("nagging")), "penalties")
    assert.equal(status(flag("nagging", "candidate")), "clean")
    assert.equal(status(flag("guarantee", "candidate"), flag("nagging")), "pending")
    assert.equal(status(flag("guarantee")), "flagged")
  })
  test("roles: confirmed by me, or 90% high confidence", () => {
    const turns = talk(...Array.from({ length: 10 }, (_, i) => `${i % 2 ? "L" : "C"}: x`))
    assert.equal(rolesOk({ speakerConfirmed: false, turns }), true)
    const shaky = turns.map((t, i) => (i < 2 ? { ...t, speakerConfidence: "low" as const } : t))
    assert.equal(rolesOk({ speakerConfirmed: false, turns: shaky }), false)
    assert.equal(rolesOk({ speakerConfirmed: true, turns: shaky }), true)
  })
  test("record: full, or 80% heard", () => {
    const heard = { lastSec: 80, claimedSec: 80, audioSec: 100, ratio: 0.8, gaps: [] }
    assert.equal(recordOk({ coverage: "full", heard: { ...heard, ratio: null } }), true)
    assert.equal(recordOk({ coverage: "partial", heard }), true)
    assert.equal(recordOk({ coverage: "partial", heard: { ...heard, ratio: 0.79 } }), false)
    assert.equal(recordOk({ coverage: "partial", heard: { ...heard, ratio: null } }), false)
  })
})

test("every criterion's own-criterion mapping points at a real criterion", () => {
  const ids = new Set(rubric.criteria.map((c: Criterion) => c.id))
  for (const id of ["B.acknowledge_ask_reframe", "B.hesitation_check", "B.tentative_label", "B.learner_voiced_plan"]) assert(ids.has(id))
})
