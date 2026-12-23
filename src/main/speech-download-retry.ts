/**
 * A speech model that could not be downloaded (offline at first start, a proxy that signs in late) is tried again while
 * the app runs, with growing pauses and at once when the network returns. Pure of Electron: see lifecycle/.
 */
const TICK_MS = 15_000
const PAUSES_MS = [1, 5, 15, 30].map((minutes) => minutes * 60_000)

export interface SpeechDownloadRetryDeps {
  /** Whether the selected model still has to be fetched. Never touches the network. */
  missing: () => Promise<boolean>
  /** One download attempt. Its failure is recorded by the downloader itself. */
  attempt: () => Promise<void>
  online: () => boolean
  /** The network just returned: for downloads with a schedule of their own. */
  onBackOnline: () => void
  captureActive: () => boolean
  /** A weak PC never downloads during a meeting. */
  weak: () => boolean
  now: () => number
  arm: (ms: number, fn: () => void) => () => void
}

export function createSpeechDownloadRetry(deps: SpeechDownloadRetryDeps) {
  let due = 0
  let failures = 0
  let running = false
  let wasOnline = true
  let started = false

  async function step(): Promise<void> {
    const online = deps.online()
    if (online && !wasOnline) {
      due = 0
      deps.onBackOnline()
    }
    wasOnline = online
    if (running || !online || deps.now() < due || (deps.weak() && deps.captureActive())) return
    running = true
    try {
      if (await deps.missing()) {
        await deps.attempt()
        due = deps.now() + PAUSES_MS[Math.min(++failures, PAUSES_MS.length - 1)]
        if (!(await deps.missing())) failures = 0
      } else {
        failures = 0
        due = deps.now() + PAUSES_MS[0]
      }
    } catch {
      due = deps.now() + PAUSES_MS[0]
    } finally {
      running = false
    }
  }

  const tick = (): void => {
    void step()
    deps.arm(TICK_MS, tick)
  }

  return {
    /** The first attempt is the one made at boot; this follows it. */
    start(): void {
      if (started) return
      started = true
      wasOnline = deps.online()
      due = deps.now() + PAUSES_MS[0]
      deps.arm(TICK_MS, tick)
    }
  }
}
