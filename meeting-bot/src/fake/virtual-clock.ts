import type { Cancel, Clock, Scheduler } from '../core/types'

interface Timer {
  id: number
  due: number
  fn: () => void
  every: number | null
  cancelled: boolean
}

const flush = (): Promise<void> => new Promise((r) => setImmediate(r))

/**
 * Deterministic clock + scheduler. Time moves only through advance(); after each distinct due time the event
 * loop is drained (setImmediate) so awaited chains in the code under test settle before time moves on.
 */
export class VirtualClock implements Clock, Scheduler {
  private t: number
  private seq = 0
  private readonly timers: Timer[] = []

  constructor(startMs = 0) {
    this.t = startMs
  }

  now(): number {
    return this.t
  }

  setTimeout(fn: () => void, ms: number): Cancel {
    return this.add(fn, ms, null)
  }

  setInterval(fn: () => void, ms: number): Cancel {
    return this.add(fn, ms, ms)
  }

  pending(): number {
    return this.timers.filter((x) => !x.cancelled).length
  }

  private add(fn: () => void, ms: number, every: number | null): Cancel {
    const timer: Timer = { id: ++this.seq, due: this.t + Math.max(0, ms), fn, every, cancelled: false }
    this.timers.push(timer)
    return () => {
      timer.cancelled = true
    }
  }

  private next(limit: number): Timer | null {
    let best: Timer | null = null
    for (const x of this.timers) {
      if (x.cancelled || x.due > limit) continue
      if (!best || x.due < best.due || (x.due === best.due && x.id < best.id)) best = x
    }
    return best
  }

  private prune(): void {
    for (let i = this.timers.length - 1; i >= 0; i--) if (this.timers[i].cancelled) this.timers.splice(i, 1)
  }

  /** Drain pending microtasks/IO callbacks without moving time. */
  async settle(): Promise<void> {
    await flush()
  }

  async advance(ms: number): Promise<void> {
    const target = this.t + ms
    await flush()
    for (;;) {
      const first = this.next(target)
      if (!first) break
      this.t = first.due
      // run every timer due at this instant (including ones they add for the same instant), then drain
      for (let x = this.next(this.t); x; x = this.next(this.t)) {
        if (x.every !== null) x.due = this.t + x.every
        else x.cancelled = true
        x.fn()
      }
      this.prune()
      await flush()
    }
    this.t = target
    await flush()
  }
}
