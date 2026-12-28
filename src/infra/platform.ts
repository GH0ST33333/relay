/** The browser features the vault needs, behind one interface so tests can supply their own. */
import { systemClock, type Clock } from "./clock"

export type TabMessage = "locked" | "changed"

export type Platform = {
  origin: string
  clock: Clock
  /**
   * §2.3, one writer at a time. Resolves true if this tab now holds the lock. `onLost` runs if another tab takes over.
   */
  acquireWriter(name: string, steal: boolean, onLost: () => void): Promise<{ held: boolean; release: () => void }>
  openChannel(name: string, onMessage: (message: TabMessage) => void): { post(message: TabMessage): void; close(): void }
  /** Asks the browser not to clear this site's data when the disk fills up. */
  persist(): Promise<boolean>
  storage(): Promise<{ usedBytes: number | null; persisted: boolean }>
}

export const browserPlatform: Platform = {
  get origin() {
    return location.origin
  },
  clock: systemClock,

  acquireWriter(name, steal, onLost) {
    return new Promise((resolve) => {
      let holding = false
      let release = () => {}
      const options: LockOptions = steal ? { steal: true } : { ifAvailable: true }
      navigator.locks
        .request(name, options, (lock) => {
          if (!lock) {
            resolve({ held: false, release })
            return undefined
          }
          holding = true
          return new Promise<void>((done) => {
            release = () => {
              holding = false
              done()
            }
            resolve({ held: true, release: () => release() })
          })
        })
        // The browser rejects this promise when another tab steals the lock.
        .catch(() => {
          if (holding) onLost()
          else resolve({ held: false, release })
        })
    })
  },

  openChannel(name, onMessage) {
    const channel = new BroadcastChannel(name)
    channel.onmessage = (event: MessageEvent<TabMessage>) => onMessage(event.data)
    return { post: (message) => channel.postMessage(message), close: () => channel.close() }
  },

  async persist() {
    return navigator.storage.persisted().then((already) => already || navigator.storage.persist())
  },

  async storage() {
    const [estimate, persisted] = await Promise.all([navigator.storage.estimate(), navigator.storage.persisted()])
    return { usedBytes: estimate.usage ?? null, persisted }
  },
}
