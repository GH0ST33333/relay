/**
 * §2.2. About 1,000 peaks, worked out once at import and stored, so no later screen has to decode the sound again.
 * Decoding straight to 8 kHz keeps memory small: phone audio has nothing above that anyway.
 */
export const POINTS = 1000
const SAMPLE_RATE = 8000
/** Longer than any counselling call. Decoding a two-hour file would need more memory than the picture is worth. */
const MAX_SECONDS = 40 * 60

export async function measureWaveform(bytes: ArrayBuffer, durationSec: number | null): Promise<{ points: number[]; durationSec: number } | null> {
  if (durationSec !== null && durationSec > MAX_SECONDS) return null
  try {
    // decodeAudioData takes the buffer away from the caller, so it gets a copy.
    const audio = await new OfflineAudioContext(1, 1, SAMPLE_RATE).decodeAudioData(bytes.slice(0))
    return { points: peaks(audio.getChannelData(0), POINTS), durationSec: audio.duration }
  } catch {
    return null
  }
}

export function peaks(samples: Float32Array, count: number): number[] {
  const size = Math.max(1, samples.length / count)
  const out: number[] = []
  let top = 0
  for (let i = 0; i < Math.min(count, samples.length); i++) {
    let peak = 0
    for (let j = Math.floor(i * size); j < Math.min(samples.length, Math.floor((i + 1) * size)); j++) peak = Math.max(peak, Math.abs(samples[j] ?? 0))
    out.push(peak)
    top = Math.max(top, peak)
  }
  return out.map((p) => Math.round((top ? p / top : 0) * 1000) / 1000)
}
