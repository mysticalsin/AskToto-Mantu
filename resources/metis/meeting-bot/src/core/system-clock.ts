import type { Cancel, Clock, Scheduler } from './types'

/** Production clock and scheduler. Tests use VirtualClock (src/fake/virtual-clock.ts) instead. */
export const systemClock: Clock & Scheduler = {
  now: () => Date.now(),
  setTimeout(fn, ms): Cancel {
    const t = setTimeout(fn, ms)
    return () => clearTimeout(t)
  },
  setInterval(fn, ms): Cancel {
    const t = setInterval(fn, ms)
    return () => clearInterval(t)
  }
}
