/** Files in and out of the page, and the clipboard. Everything here happens because I clicked something. */

/** Length from the file's own header, without decoding the sound. null if the browser can't tell. */
export function audioDuration(blob: Blob): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob)
    const audio = document.createElement("audio")
    const finish = (seconds: number | null) => {
      audio.removeAttribute("src")
      URL.revokeObjectURL(url)
      resolve(seconds)
    }
    audio.preload = "metadata"
    audio.onloadedmetadata = () => finish(Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : null)
    audio.onerror = () => finish(null)
    audio.src = url
  })
}

export function saveToDisk(fileName: string, blob: Blob): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = fileName
  link.click()
  // The download has its own copy by the time the next task runs.
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

export const copyToClipboard = (text: string) => navigator.clipboard.writeText(text)
