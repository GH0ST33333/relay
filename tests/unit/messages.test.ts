/**
 * The exact messages Relay copies for one fictional call, kept as files in docs/messages to read and to try in Gemini.
 * If a prompt, the rubric or the answer format changes, this fails until the files are written again:
 * UPDATE_MESSAGES=1 npm test -- messages
 */
import { describe, test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { OPEN, rubric, run, sample } from "./pipeline"
import { buildReviewPacket, buildStrategyPacket } from "../../src/domain/packet/build"

const s = sample("F02")
const { transcript, review } = run(s)
const ids = (sourceRevision: number) => ({ packetId: "pkt_samplesamplesample0", callId: "cal_samplesamplesample0", sourceRevision, rubricVersion: rubric.version })
const common = { rubric, lessons: [], hide: [] }

const messages: Record<string, string> = {
  "1-review-with-recording.txt": buildReviewPacket({ ...common, ids: ids(0), transcript: null }).text,
  "2-review-text-only.txt": buildReviewPacket({ ...common, ids: ids(1), transcript: { ...transcript, speakerConfirmed: true } }).text,
  "3-strategy.txt": buildStrategyPacket({ ids: ids(1), transcript, review, purpose: review.purpose, contact: OPEN, now: Date.parse(s.call.startedAt), hide: [], memory: { learnerHistory: "", lessons: "", playbook: "", examples: "" } }).text,
}

describe("docs/messages holds exactly what Relay copies", () => {
  for (const [name, text] of Object.entries(messages)) test(name, () => {
    const path = `docs/messages/${name}`
    if (process.env.UPDATE_MESSAGES) {
      mkdirSync("docs/messages", { recursive: true })
      writeFileSync(path, text)
    }
    assert.equal(readFileSync(path, "utf8"), text)
  })
})
