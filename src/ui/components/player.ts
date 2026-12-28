/** Plays a few seconds around one line. The browser streams the file, so nothing is decoded until I press play (§2.2). */
export const AROUND_MS = 3000

export class ClipPlayer {
  private readonly audio = document.createElement("audio")
  private stopAt = Infinity
  private readonly url: string
  /** Gemini's times drift on longer calls, so the window can be moved and the shift is remembered. */
  shiftMs = 0

  constructor(blob: Blob, readonly from: "attached" | "stored") {
    this.url = URL.createObjectURL(blob)
    this.audio.preload = "metadata"
    this.audio.src = this.url
    // Fires only while sound is playing, so an idle page does no work.
    this.audio.addEventListener("timeupdate", () => {
      if (this.audio.currentTime * 1000 >= this.stopAt) this.audio.pause()
    })
  }

  async play(startMs: number, endMs: number): Promise<void> {
    const from = Math.max(0, startMs + this.shiftMs - AROUND_MS)
    this.stopAt = endMs + this.shiftMs + AROUND_MS
    this.audio.currentTime = from / 1000
    await this.audio.play()
  }

  pause() {
    this.audio.pause()
  }

  dispose() {
    this.audio.pause()
    this.audio.removeAttribute("src")
    URL.revokeObjectURL(this.url)
  }
}
