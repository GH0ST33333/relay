/** A pretend browser: any number of tabs sharing one writer lock and one message channel. */
import type { Platform, TabMessage } from "../../src/infra/platform"
import { fakeClock } from "./helpers"

export function browser(origin = "http://localhost:41730", start = "2026-12-28T10:00:00+05:30") {
  const clock = fakeClock(start)
  let holder: { lost: () => void } | null = null
  const channels = new Set<{ name: string; onMessage: (m: TabMessage) => void }>()
  const tab = (): Platform => ({
    origin, clock,
    acquireWriter(_name, steal, onLost) {
      if (holder && !steal) return Promise.resolve({ held: false, release: () => {} })
      holder?.lost()
      const me = { lost: onLost }
      holder = me
      return Promise.resolve({ held: true, release: () => { if (holder === me) holder = null } })
    },
    openChannel(name, onMessage) {
      const me = { name, onMessage }
      channels.add(me)
      return { post: (m) => [...channels].filter((c) => c !== me && c.name === name).forEach((c) => c.onMessage(m)), close: () => channels.delete(me) }
    },
    persist: () => Promise.resolve(true),
    storage: () => Promise.resolve({ usedBytes: 1, persisted: true }),
  })
  return { clock, tab }
}
