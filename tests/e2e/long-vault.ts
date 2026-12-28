/** A vault with a long list of calls, for long-list.test.mjs. Fictional, and saved by the app's own services. */
import "fake-indexeddb/auto"
import { writeFileSync } from "node:fs"
import { good, opened } from "../unit/session"
import { toIstIso } from "../../src/domain/time"
import { aliasFor } from "../../src/domain/ids"
import { put, type Op } from "../../src/infra/db"
import { exportBackup } from "../../src/services/backup"
import { newCallOps } from "../../src/services/calls"
import { newLearner } from "../../src/services/learners"

const [file = "", calls = "0"] = process.argv.slice(2)
const { vault, ctx } = await opened()
const newest = Date.parse("2026-12-20T18:30:00+05:30")
const ops: Op[] = []
for (let i = 0; i < Number(calls); i++) {
  // Recent calls look alike. A few old ones have the widest entry of every column, so the columns would jump when they arrive.
  const old = i % 60 === 47 && i > 100
  const learner = await newLearner(ctx, { alias: aliasFor(i + 1), displayName: old ? "Venkatanarasimharaju Wamanrao Mukhopadhyay" : "Asha" })
  const { call } = newCallOps(ctx, { learnerId: learner.id, startedAt: toIstIso(newest - i * 7_200_000), durationSec: old ? 7384 : 300, keepAudio: false, source: { type: "upload", fileName: null, fileHash: null, sizeBytes: null, mime: null } })
  ops.push(put("learners", learner), put("calls", {
    ...call, purpose: old ? "full_counselling" : "follow_up", status: old ? "stale" : "reviewed",
    summary: { A: old ? 100 : 8, B: old ? 100 : 7, callScore: old ? 100 : 7, coverage: 1, integrity: old ? "flagged" : "clean", openQuestions: 0, mainConcern: old ? "whether an uninterruptible-programme-recognition letter is needed" : "fees", hasStrategy: false },
  }))
}
await ctx.write(ops)
writeFileSync(file, new Uint8Array(await good(await exportBackup(vault, ctx)).blob.arrayBuffer()))
