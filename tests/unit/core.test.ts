import { describe, test } from "node:test"
import assert from "node:assert/strict"
import { PHONE, talk } from "./helpers"
import { sample, run } from "./pipeline"
import { normalisePhone, readFileName } from "../../src/domain/filename"
import { derivedId, makeId } from "../../src/domain/ids"
import { CALL_TABLE, canStartWaiting, JOB_TABLE, nextCallStatus, nextJobState, nextQuestionStatus, promiseStateNow, resumeJob } from "../../src/domain/state"
import { istDay, parseClock, showClock, showDateTime, showDuration, toIstIso } from "../../src/domain/time"
import { computeMetrics, isOpenQuestion } from "../../src/domain/detect/metrics"
import { findDates, resolveDue } from "../../src/domain/detect/when"
import { findAmounts, statesTotal } from "../../src/domain/detect/money"
import type { CallStatus, JobState } from "../../src/domain/types"

describe("India time on any device (the suite runs with a US time zone)", () => {
  test("midnight in India decides the day", () => {
    assert.equal(istDay(Date.parse("2026-12-27T18:29:59Z")), "2026-12-27")
    assert.equal(istDay(Date.parse("2026-12-27T18:30:00Z")), "2026-12-28")
    assert.equal(toIstIso(Date.parse("2026-12-28T04:35:06Z")), "2026-12-28T10:05:06+05:30")
    assert.equal(showDateTime("2026-12-28T12:30:00Z"), "Mon 28 Dec, 6:00 pm")
  })
  test("clock times", () => {
    assert.deepEqual(["06:34", "6:34", "1:06:34", "75:10", "06:34.5"].map(parseClock), [394000, 394000, 3994000, 4510000, 394500])
    for (const bad of ["6:75", "abc", "", "1:75:00", "6"]) assert.equal(parseClock(bad), null, bad)
    assert.deepEqual([showClock(394000), showClock(3994000), showClock(null), showDuration(545), showDuration(60), showDuration(null)], ["06:34", "1:06:34", "--:--", "9 min 5 s", "1 min", "Unknown length"])
  })
})

describe("IDs (§5)", () => {
  const bytes = (n: number) => new Uint8Array(10).fill(n)
  const morning = Date.parse("2026-12-28T00:00:01+05:30")
  test("they sort by day and give away nothing finer than the day", () => {
    assert.equal(makeId("call", morning, bytes(1)), makeId("call", Date.parse("2026-12-28T23:59:59+05:30"), bytes(1)))
    assert(makeId("call", morning, bytes(255)) < makeId("call", morning + 86_400_000, bytes(0)))
    assert.match(makeId("packet", morning, bytes(200)), /^pkt_[0-9a-hjkmnp-tv-z]{20}$/)
    assert.throws(() => makeId("call", morning, new Uint8Array(4)), /random bytes/)
  })
  test("derived IDs repeat for the same input and differ for others", () => {
    assert.equal(derivedId("question", "a", "b"), derivedId("question", "a", "b"))
    const many = new Set(Array.from({ length: 20_000 }, (_, i) => derivedId("question", "lrn", `t${i}`)))
    assert.equal(many.size, 20_000)
    assert.notEqual(derivedId("question", "a|b"), derivedId("question", "a", "c"))
  })
})

describe("state machines (§5.15)", () => {
  test("calls: the usual road, and the moves that must not exist", () => {
    let s: CallStatus = "imported"
    for (const e of ["queue", "paste", "validate", "pass_needs_speakers", "confirm_speakers", "edit_transcript", "undo_edit", "edit_transcript", "request_review"] as const) {
      const next = nextCallStatus(s, e)
      assert(next.ok, `${s} ${e}`)
      s = next.value
    }
    assert.equal(s, "awaiting_review")
    for (const [from, event] of [["imported", "pass"], ["awaiting_review", "confirm_speakers"], ["duplicate", "queue"], ["skipped", "paste"], ["reviewed", "pass"]] as const) assert.equal(nextCallStatus(from, event).ok, false, `${from} ${event}`)
    assert.deepEqual(nextCallStatus("validation_failed", "keep_previous"), { ok: true, value: "reviewed" })
  })
  test("jobs: any live state can pause, fail or be skipped, and resume goes back exactly", () => {
    const live: JobState[] = ["queued", "packet_ready", "waiting_for_answer", "answer_received", "validating"]
    for (const from of live) {
      for (const [event, to] of [["pause", "paused"], ["fail", "failed"], ["skip", "skipped"]] as const) assert.deepEqual(nextJobState(from, event), { ok: true, value: to })
      assert.deepEqual(resumeJob({ state: "paused", pausedFrom: from }), { ok: true, value: from })
    }
    assert.equal(nextJobState("skipped", "retry").ok, false)
    assert.equal(resumeJob({ state: "done", pausedFrom: null }).ok, false)
    assert.equal(canStartWaiting("a", [{ id: "a", state: "waiting_for_answer" }, { id: "b", state: "done" }]), true)
    assert.equal(canStartWaiting("a", [{ id: "b", state: "waiting_for_answer" }]), false)
  })
  test("every state can be reached", () => {
    for (const [table, start] of [[CALL_TABLE, "imported"], [JOB_TABLE, "queued"]] as const) {
      const seen = new Set<string>([start])
      for (let grew = true; grew;) {
        grew = false
        for (const s of [...seen]) for (const to of Object.values((table as Record<string, Record<string, string>>)[s] ?? {})) if (!seen.has(to)) { seen.add(to); grew = true }
      }
      assert.deepEqual(Object.keys(table).filter((s) => !seen.has(s)), [])
    }
  })
  test("questions reopen when asked again; promises are overdue only by the clock", () => {
    assert.deepEqual(nextQuestionStatus("answered", "asked_again"), { ok: true, value: "open" })
    const p = { state: "proposed" as const, myState: null, completion: null, dueAt: null }
    assert.equal(promiseStateNow(p, 1e15), "proposed", "no due time, so never overdue")
    assert.equal(promiseStateNow({ ...p, dueAt: "2026-01-01T00:00:00+05:30", myState: "cancelled" }, 1e15), "cancelled")
  })
})

describe("file names (§10.1)", () => {
  test("dates, times and numbers in the forms dialers use", () => {
    const cases: [string, string | null, string | null][] = [
      [`${PHONE}_20261214_164512.mp3`, "2026-12-14T16:45:12+05:30", PHONE], [`+91${PHONE}-2026-12-14-16-45.wav`, "2026-12-14T16:45:00+05:30", PHONE], ["14-12-2026 0905.m4a", "2026-12-14T09:05:00+05:30", null],
      ["2026-12-14.mp3", "2026-12-14T12:00:00+05:30", null], ["recording (3).mp3", null, null], ["call-1765.mp3", null, null], [`0${PHONE}.amr`, null, PHONE],
    ]
    for (const [name, startedAt, phone] of cases) assert.deepEqual(readFileName(name), { startedAt, phone }, name)
  })
  test("a number that looks like a date isn't read as one", () => {
    const tricky = ["98202", "61201"].join("")
    assert.deepEqual(readFileName(`${tricky}.mp3`), { startedAt: null, phone: tricky })
    assert.deepEqual([normalisePhone(`+91 ${PHONE}`), normalisePhone("12345")], [PHONE, null])
  })
})

describe("due times (§10.4, §15.2)", () => {
  const due = (words: string, line: string, at = "2026-12-28T16:45:00+05:30") => resolveDue(words, line, at)
  test("'kal' needs the verb to say which way", () => {
    assert.equal(due("kal", "kal bhejunga"), "2026-12-29T23:59:00+05:30")
    assert.equal(due("kal", "kal bheja tha"), "2026-12-27T23:59:00+05:30")
    assert.equal(due("kal", "kal dekhte"), null)
  })
  test("clear words resolve; vague ones stay words", () => {
    assert.equal(due("aaj shaam 6 baje", "aaj shaam 6 baje tak bhej dunga"), "2026-12-28T18:00:00+05:30")
    assert.equal(due("Monday 7 baje", "Monday 7 baje call karunga"), "2027-01-04T19:00:00+05:30", "said on a Monday, it means the next one")
    assert.equal(due("5 Jan", "5 Jan tak"), "2027-01-05T23:59:00+05:30")
    assert.equal(due("kal subah 11 baje", "kal subah 11 baje call karunga"), "2026-12-29T11:00:00+05:30")
    for (const vague of ["salary ke baad", "next week", "month end", "Diwali ke baad", "jaldi"]) assert.equal(due(vague, `${vague} bhar dunga`), null, vague)
    assert.equal(resolveDue("kal", "kal bhejunga", null), null, "no call date, no due date")
    // The verb beside "kal" decides, whatever else is said in the same breath.
    assert.equal(due("kal", "Exam dates aur weekly plan main kal bhejunga, aur Monday 7 baje baat karte hain. Kuch miss kiya?"), "2026-12-29T23:59:00+05:30")
    assert.equal(due("kal", "Brochure kal bheja tha, baaki dates pata karke bataunga."), "2026-12-27T23:59:00+05:30")
    assert.equal(due("shaam tak", "shaam tak bhej dunga", "2026-12-28T21:00:00+05:30"), null, "this evening is already over")
  })
})

describe("amounts", () => {
  test("Hinglish numbers", () => {
    const value = (t: string) => findAmounts(t).map((a) => a.value)
    const cases: [string, number[]][] = [["sava lakh", [125000]], ["dedh lakh", [150000]], ["dhai lakh", [250000]], ["sadhe teen lakh", [350000]], ["1.2 lakh", [120000]], ["ek lakh bees hazaar", [120000]], ["50k", [50000]], ["0% interest", [0]], ["पचास हज़ार", [50000]], ["6-10 lakh", [600000]], ["job ke saath", []], ["bata do", []], ["saal 2026", []]]
    for (const [text, expected] of cases) assert.deepEqual(value(text), expected, text)
  })
  test("a total is a total only near the word", () => {
    assert(statesTotal("Total 1,20,000 hai") && statesTotal("1.2 lakh kul milake") && statesTotal("Poori fees dedh lakh"))
    assert(!statesTotal("Fees 1,20,000 hai") && !statesTotal("Total batata hoon. Pehle 5,000 per month."))
  })
  test("calendar dates", () => assert.deepEqual(findDates("15 Jan, 2027-01-05, 5/1/27, 20 tareekh").map((d) => [d.day, d.month, d.year]), [[15, 1, null], [5, 1, 2027], [5, 1, 2027], [20, null, null]]))
})

describe("metrics (§8.2)", () => {
  const m = (turns: ReturnType<typeof talk>, rolesOk = true) => computeMetrics({ turns, rolesOk, learnerNames: [], tags: null, moments: [] })
  test("talk share counts shared time once, on its own", () => {
    const r = m(talk("C@00:00-00:10: a b", "L@00:08-00:14: c d", "O@00:14-00:16: e f"))
    assert.deepEqual([r.overlapSec, r.talkShare], [2, 10 / 16])
  })
  test("a 'haan ji' doesn't break a monologue; a real reply does", () => {
    assert.equal(m(talk("C@00:00-00:30: x", "L@00:30-00:31: Haan ji.", "C@00:31-01:00: y")).longestCounsellorSec, 60)
    assert.equal(m(talk("C@00:00-00:30: x", "L@00:30-00:35: Mujhe exam ka batao", "C@00:35-01:00: y")).longestCounsellorSec, 30)
  })
  test("whole-second times can't show a 0.3 s gap, so that count is withheld", () => {
    const coarse = talk("L@00:00-00:05: Exam kab hai", "C@00:05-00:09: June mein")
    assert.equal(m(coarse).quickReplies, null)
    assert.equal(m(coarse.map((t) => ({ ...t, startMs: (t.startMs ?? 0) + 100 }))).quickReplies, 1)
  })
  test("no end times or unconfirmed speakers: timed numbers are missing, with a reason", () => {
    assert.match(m(talk("C@00:00: a", "L@00:05: b")).timedUnavailable ?? "", /no start or end time/)
    assert.match(m(talk("C@00:00-00:04: a", "L@00:05-00:06: b"), false).timedUnavailable ?? "", /who is speaking/)
  })
  test("Hindi's opening 'kya' expects yes or no", () => {
    for (const open of ["Aap kya karte ho?", "MBA kyun karna hai?", "Kya goal hai aapka?", "Aapko ye kisne bataya?", "Apne baare mein bataiye?"]) assert(isOpenQuestion(open), open)
    for (const closed of ["Kya aap job karte ho?", "Kya ye theek hai?", "Theek hai?", "Fees dekh lein?"]) assert(!isOpenQuestion(closed), closed)
  })
  test("a third with fewer than two directional lines is unavailable, and what was left out is counted", () => {
    const { thirds, whole } = run(sample("F02")).review.metrics.changeTalk
    assert(thirds.every((t) => (t.share === null) === (t.change + t.sustain < 2)))
    assert.equal(whole.change + whole.sustain + whole.excluded, 15)
  })
})
