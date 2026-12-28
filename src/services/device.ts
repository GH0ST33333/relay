/** What the page may do with my computer: read a file I chose, save one, copy text. The page itself never touches infra/. */
import { fail, ok, type Result } from "../domain/result"
import { audioDuration, copyToClipboard, saveToDisk } from "../infra/files"
import { measureWaveform } from "../infra/waveform"
import type { NewRecording } from "./calls"

const AUDIO = /\.(mp3|m4a|wav|aac|ogg|oga|opus|flac|amr|3gp|webm|mp4)$/i
/** Far above a 15-minute call. Stops a film dropped here by mistake from filling the memory. */
const MAX_BYTES = 200 * 1024 * 1024

export async function readRecording(file: File): Promise<Result<NewRecording>> {
  if (!file.type.startsWith("audio/") && !AUDIO.test(file.name)) return fail("not_audio", `"${file.name}" isn't an audio file. Nothing was imported.`)
  if (file.size > MAX_BYTES) return fail("too_big", `"${file.name}" is over 200 MB, which is far more than a call. Nothing was imported.`)
  const bytes = await file.arrayBuffer().catch(() => null)
  if (!bytes) return fail("unreadable", `"${file.name}" couldn't be read. Is it still on this computer?`)
  const fromHeader = await audioDuration(file)
  const wave = await measureWaveform(bytes, fromHeader)
  return ok({ fileName: file.name, mime: file.type, bytes, durationSec: fromHeader ?? wave?.durationSec ?? null, waveform: wave?.points ?? null })
}

export const saveFile = saveToDisk

export async function copyText(text: string): Promise<Result<null>> {
  try {
    await copyToClipboard(text)
    return ok(null)
  } catch {
    return fail("clipboard", "The browser didn't allow copying. Select the text below and copy it yourself.")
  }
}
