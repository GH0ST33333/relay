/** §10.4. What each side said they would do, and what later calls show was done. Silence is never shown as a failure (§5.5). */
import type { PromiseObservation, PromiseRecord, TurnRef } from "../types"
import { SCHEMA_VERSION } from "../types"
import { has, pattern } from "../detect/match"
import { keywords, overlap } from "../detect/topics"
import { derivedId } from "../ids"
import type { CallEvidence } from "./merge"

const STATE: Record<PromiseObservation["agreement"], "proposed" | "agreed" | "cancelled"> = { proposed: "proposed", agreed: "agreed", declined: "cancelled", unclear: "proposed" }

/** Verbs that say nothing about what was promised: "Send the fee breakup" is about the fee breakup. */
const VERBS = new Set(["send", "share", "give", "check", "confirm", "call", "whatsapp", "talk", "discuss", "bring", "get", "make", "exact", "details", "back", "pay", "submit", "bhej", "today", "tomorrow"])
const about = (text: string) => keywords(text).filter((w) => !VERBS.has(w))

const RECEIVED = pattern("(?:mil|aa)\\s+ga(?:ya|yi|ye|yaa)|dekh\\s+li?ya|dekha\\s+(?:maine|hai)|padh\\s+li?ya|received|got\\s+it|मिल\\s+ग\\S+|देख\\s+लिया")
const THEY_DID = pattern("bhej\\s+di?y[ae]|bhar\\s+di?y[ae]|kar\\s+di?y[ae]|kar\\s+l[ie]y?[ae]?|baat\\s+(?:kar\\s+li|ho\\s+gayi)|ho\\s+ga(?:ya|yi)|भेज\\s+दि\\S+|कर\\s+दि\\S+")
const NOT_YET = pattern("nahi|nahin|nai|not|abhi\\s+tak\\s+nahi|नहीं")
/** "…mil gaya, par exam ka pata nahi": only the first part says something arrived. */
const clauses = (text: string) => text.split(/[,.?!।;]|(?<![\p{L}\p{M}])(?:par|lekin|but|magar|पर|लेकिन)(?![\p{L}\p{M}])/iu)

/** A learner line in a later call that shows this was done, or null. */
function doneIn(promise: PromiseRecord, calls: readonly CallEvidence[]): { at: string; ref: TurnRef } | null {
  const subject = about(promise.action)
  if (!subject.length) return null
  const sign = promise.owner === "counsellor" ? RECEIVED : THEY_DID
  for (const { call, transcript } of calls) {
    for (const [i, turn] of transcript.turns.entries()) {
      if (turn.speaker !== "learner" && turn.speaker !== "other") continue
      for (const clause of clauses(turn.text)) {
        if (!has(sign, clause) || has(NOT_YET, clause)) continue
        // "Haan mil gaya" answers whatever I just asked about.
        const asked = keywords(clause).length <= 1 && transcript.turns[i - 1]?.speaker === "counsellor" ? transcript.turns[i - 1]?.text ?? "" : ""
        if (overlap(subject, about(`${clause} ${asked}`)) >= 0.5) return { at: call.startedAt ?? call.createdAt, ref: { callId: call.id, turnId: turn.id } }
      }
    }
  }
  return null
}

export function mergePromises(learnerId: string, calls: readonly CallEvidence[], existing: readonly PromiseRecord[], now: string): PromiseRecord[] {
  const mine = new Map(existing.map((p) => [p.id, p]))
  return calls.flatMap(({ call, review }, index) => {
    const seen = new Map<string, number>()
    return review.promises.map((o): PromiseRecord => {
      const own = o.evidence.find((e) => e.role === o.owner)
      const basis = own ?? o.evidence[0]
      const turnId = basis?.turnId ?? ""
      // One line can hold two promises ("dates aur plan dono bhejunga").
      const nth = seen.get(turnId) ?? 0
      seen.set(turnId, nth + 1)
      const id = derivedId("promise", learnerId, call.id, o.owner, turnId, String(nth))
      const before = mine.get(id)
      const record: PromiseRecord = {
        id, learnerId, owner: o.owner, action: o.action, dueWords: o.dueWords, dueAt: o.dueAt, state: STATE[o.agreement], source: { callId: call.id, turnId }, completion: null,
        myState: before?.myState ?? null, quote: basis?.quote ?? "", basis: own ? "promise" : "request", createdAt: before?.createdAt ?? now, updatedAt: now, schemaVersion: SCHEMA_VERSION,
      }
      const done = record.state === "cancelled" ? null : doneIn(record, calls.slice(index + 1))
      if (done) return { ...record, state: "done", completion: { at: done.at, how: "later_call_evidence", evidence: done.ref } }
      if (record.myState === "done") return { ...record, completion: before?.completion ?? { at: now, how: "me", evidence: null } }
      return record
    })
  })
}

/** The same thing promised again in a later call: only the latest one is worth showing. */
export function latestOnly(promises: readonly PromiseRecord[]): PromiseRecord[] {
  return promises.filter((p, i) => !promises.slice(i + 1).some((q) => q.owner === p.owner && q.source.callId !== p.source.callId && overlap(about(p.action), about(q.action)) >= 0.6))
}
