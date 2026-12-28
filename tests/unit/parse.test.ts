import { describe, test } from "node:test"
import assert from "node:assert/strict"
import { readPartialJson } from "../../src/domain/packet/json"
import { checkIdentity, MAX_PASTE_BYTES, parseParts, tooLarge, type Parsed } from "../../src/domain/packet/parse"

const env = { packetId: "pkt_a", callId: "cal_a", step: "review_with_transcript", sourceRevision: 0, promptVersion: "reviewer.v5", rubricVersion: "5.1.0" }
const turn = (n: number, text = `line ${n}`) => ({ g: `g${n}`, speaker: "LEARNER", otherLabel: null, speakerConfidence: "high", start: "00:01", end: "00:02", text, gloss: null })
const transcript = { language: "hinglish", durationHeard: "00:10", limitations: [], turns: [1, 2, 3, 4].map((n) => turn(n)) }
const review = { purpose: "follow_up", limitations: [], ratings: [{ criterionId: "A.discovery", rating: 2 }, { criterionId: "A.listening", rating: 3 }], coaching: { keep: [], thirtySecond: { strongest: "x" } } }
const full = { ...env, transcript, review }

const turnsOf = (p: Parsed) => (p.kind === "unreadable" ? [] : ((p.value.transcript as { turns: { g: string }[] }).turns ?? []).map((t) => t.g))
const completed = (p: Parsed) => {
  assert.equal(p.kind, "complete", p.kind === "unreadable" ? p.message : p.kind)
  return p.kind === "complete" ? p.value : {}
}

describe("paste-back parsing (§6.7)", () => {
  test("JSON inside Markdown fences and prose is found", () => {
    const text = `Sure! Here is the review {as asked}:\n\n\`\`\`json\n${JSON.stringify(full, null, 2)}\n\`\`\`\nLet me know if you need more.`
    assert.deepEqual(completed(parseParts([text], "combined")), full)
  })

  test("braces and brackets inside strings don't confuse it", () => {
    const odd = { ...full, transcript: { ...transcript, turns: [turn(1, 'fees {"50k"} ] } hai "sir" \\ ok')] } }
    assert.deepEqual(completed(parseParts([JSON.stringify(odd)], "combined")), odd)
  })

  test("only the listed slips are repaired", () => {
    const p = parseParts(['{“packetId”: "pkt_a", "callId": "cal_a", "step": "review", "ratings": [{"criterionId": "A.x",},],}'], "review")
    assert.equal(p.kind, "complete")
    assert.deepEqual(p.kind === "complete" ? p.repairs : [], ["straightened quotes around a key", "removed a trailing comma"])
    const bad = parseParts(['{packetId: "pkt_a"}'], "review")
    assert.equal(bad.kind, "unreadable")
  })

  test("a cut-off answer keeps complete turns and asks for the right next one", () => {
    const text = JSON.stringify(full)
    const cut = text.slice(0, text.indexOf('"g":"g3"') + 40)
    const p = parseParts([cut], "combined")
    assert.equal(p.kind, "needs_more")
    assert.deepEqual(turnsOf(p), ["g1", "g2"])
    assert.equal(p.kind === "needs_more" ? p.ask : "", "Continue the same JSON from turn g3. Output only the remaining items.")
  })

  test("every possible cut point can be continued, as a fragment or as a new object, without losing or repeating a turn", () => {
    const text = JSON.stringify(full)
    const start = text.indexOf('"turns":[') + 9
    const endOfTurns = text.indexOf("]", text.lastIndexOf('"g":"g4"'))
    assert(endOfTurns - start > 300, "the cut points must cover all four turns")
    for (let at = start; at < endOfTurns; at++) {
      const first = text.slice(0, at)
      const p = parseParts([first], "combined")
      assert.equal(p.kind, "needs_more", `cut at ${at}`)
      const have = turnsOf(p)
      const next = have.length + 1
      const rest = [1, 2, 3, 4].filter((n) => n >= next).map((n) => turn(n))
      const fragment = `${rest.map((t) => JSON.stringify(t)).join(",")}]},"review":${JSON.stringify(review)}}`
      const asObject = JSON.stringify({ ...env, transcript: { turns: [...(next > 1 ? [turn(next - 1)] : []), ...rest] }, review })
      for (const more of [rest.length ? fragment : `]},"review":${JSON.stringify(review)}}`, asObject]) {
        const v = completed(parseParts([first, more], "combined")) as typeof full
        assert.deepEqual(v.transcript.turns.map((t) => t.g), ["g1", "g2", "g3", "g4"], `cut at ${at}`)
        assert.deepEqual(v.review, review, `cut at ${at}`)
      }
    }
  })

  test("an answer cut inside the review continues from there", () => {
    const text = JSON.stringify(full)
    const cut = text.slice(0, text.indexOf('"A.listening"') + 5)
    const p = parseParts([cut], "combined")
    assert.equal(p.kind === "needs_more" ? p.ask : "", 'Continue the same JSON from item 2 of "review.ratings". Output only the remaining items.')
    const v = completed(parseParts([cut, JSON.stringify({ criterionId: "A.listening", rating: 3 }) + `],"coaching":${JSON.stringify(review.coaching)}}}`], "combined")) as typeof full
    assert.deepEqual(v.review, review)
  })

  test("transcript first, then the review as part 2", () => {
    const p = parseParts([JSON.stringify({ ...env, transcript })], "combined")
    assert.equal(p.kind, "needs_more")
    assert.match(p.kind === "needs_more" ? p.ask : "", /Now return only the review/)
    for (const second of [{ ...env, step: "review", review }, { ...env, step: "review", ...review }]) {
      const v = completed(parseParts([JSON.stringify({ ...env, transcript }), JSON.stringify(second)], "combined")) as typeof full
      assert.deepEqual(v.review, review)
      assert.equal(v.transcript.turns.length, 4)
    }
  })

  test("a single body is read the same with or without a wrapper, even when it's cut", () => {
    for (const [shape, body, wrapper] of [["review", review, "review"], ["transcribe", transcript, "transcript"], ["strategy", { read: { realDecision: "x" }, recommendation: "nurture" }, "strategist"]] as const) {
      const flat = { ...env, ...body }
      assert.deepEqual(completed(parseParts([JSON.stringify(flat)], shape)), flat)
      assert.deepEqual(completed(parseParts([JSON.stringify({ ...env, [wrapper]: body })], shape)), flat, wrapper)
    }
    const wrapped = JSON.stringify({ ...env, transcript })
    const first = parseParts([wrapped.slice(0, wrapped.indexOf('"g3"') + 20)], "transcribe")
    assert.match(first.kind === "needs_more" ? first.ask : "", /from turn g3/)
  })

  test("two code blocks in one reply are read together", () => {
    const text = `Part 1\n\`\`\`json\n${JSON.stringify({ ...env, transcript })}\n\`\`\`\nPart 2\n\`\`\`json\n${JSON.stringify({ ...env, review })}\n\`\`\``
    assert.deepEqual(completed(parseParts([text], "combined")), full)
  })

  test("a string cut in the middle of a Devanagari word drops that turn only (F12)", () => {
    const text = JSON.stringify({ ...env, transcript: { ...transcript, turns: [turn(1), turn(2, "परीक्षा का शेड्यूल भी चेक कर दीजिए")] } })
    for (const at of [text.indexOf("शेड्यूल") + 1, text.indexOf("शेड्यूल") + 2, text.indexOf("ड्यूल") + 2]) assert.deepEqual(turnsOf(parseParts([text.slice(0, at)], "combined")), ["g1"])
    // An emoji is two code units, so the cut can leave half a character behind.
    const emoji = JSON.stringify({ ...env, transcript: { ...transcript, turns: [turn(1), turn(2, "ok 👍 sir")] } })
    assert.deepEqual(turnsOf(parseParts([emoji.slice(0, emoji.indexOf("👍") + 1)], "combined")), ["g1"])
  })

  test("a second part that doesn't fit is refused and the first is kept", () => {
    const text = JSON.stringify(full)
    const cut = text.slice(0, text.indexOf('"g":"g3"'))
    assert.equal(parseParts([cut, "Sorry, I can't continue."], "combined").kind, "unreadable")
    assert.deepEqual(turnsOf(parseParts([cut], "combined")), ["g1", "g2"])
  })

  test("over 2 MB is refused before parsing, counted in bytes", () => {
    assert.equal(tooLarge("a".repeat(MAX_PASTE_BYTES)), false)
    assert.equal(tooLarge("a".repeat(MAX_PASTE_BYTES + 1)), true)
    assert.equal(tooLarge("अ".repeat(MAX_PASTE_BYTES / 3 + 1)), true)
    const p = parseParts([`{"packetId":"${"x".repeat(MAX_PASTE_BYTES)}"}`], "review")
    assert.match(p.kind === "unreadable" ? p.message : "", /over 2 MB/)
  })

  test("text with no JSON gives a plain message", () => {
    assert.match((parseParts(["I can't listen to audio."], "review") as { message: string }).message, /no JSON answer/)
  })
})

describe("identity (§6.2, F12)", () => {
  const expected = { packetId: "pkt_a", callId: "cal_a", steps: ["review_with_transcript"], sourceRevision: 0, promptVersion: "reviewer.v5", rubricVersion: "5.1.0" }
  test("each wrong value is named", () => {
    assert.equal(checkIdentity(full, expected), null)
    assert.equal(checkIdentity({ ...full, packetId: "pkt_b" }, expected)?.field, "packetId")
    assert.equal(checkIdentity({ ...full, callId: "cal_b" }, expected)?.field, "callId")
    assert.equal(checkIdentity({ ...full, step: "strategist" }, expected)?.field, "step")
    assert.equal(checkIdentity({ ...full, sourceRevision: 1 }, expected)?.field, "sourceRevision")
    assert.equal(checkIdentity({ review }, expected)?.field, "missing")
  })
})

describe("the JSON reader", () => {
  test("agrees with JSON.parse on complete input", () => {
    for (const v of [full, [], {}, [1, -2.5, 1e3, true, null, "a\"b\\c\n\u0905"], { a: { b: [{ c: [] }] } }]) {
      const read = readPartialJson(JSON.stringify(v))
      assert(read.complete)
      assert.deepEqual(read.value, v)
    }
  })
  test("never returns a value that isn't in the full answer, wherever it is cut", () => {
    const text = JSON.stringify({ n: 1234, list: [{ a: "xyz", b: [1, 22, 333] }, { a: "q" }], flag: true })
    const whole = JSON.parse(text) as Record<string, unknown>
    for (let at = 1; at < text.length; at++) {
      const { value, complete, error } = readPartialJson(text.slice(0, at))
      assert.equal(error, null)
      assert.equal(complete, false)
      for (const [k, v] of Object.entries((value ?? {}) as Record<string, unknown>)) {
        if (Array.isArray(v)) v.forEach((item, i) => assert.deepEqual(item, (whole[k] as unknown[])[i]))
        else assert.deepEqual(v, whole[k])
      }
    }
  })
})
