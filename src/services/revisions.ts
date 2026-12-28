/** Every revision of a transcript is kept, so what Gemini said can always be compared with the words it was about. */
import { isAsJudged } from "../domain/review"
import type { Review, Transcript } from "../domain/types"
import type { Ctx } from "./context"

/**
 * The revision a review or strategy was judged on: the earliest one where every line it cites reads as it did then. The
 * lines decide, not only the number, because undoing an import starts the numbering again.
 */
export async function judgedRevision(ctx: Ctx, record: Pick<Review, "callId" | "judged">, transcript: Transcript, revision: number | null = null): Promise<Transcript | null> {
  const fits = (t: Transcript) => (revision === null || t.revision === revision) && isAsJudged(record, t)
  if (transcript.revision === (revision ?? 1) && fits(transcript)) return transcript
  const kept = await ctx.db.by<"transcripts", Transcript>("transcripts", "callId", record.callId)
  // The transcript itself may be new and not saved yet.
  return [...kept, transcript].filter(fits).sort((a, b) => a.revision - b.revision)[0] ?? null
}
