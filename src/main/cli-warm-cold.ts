/**
 * The one-shot CLI asks WarmCli starts itself. Holding them lets stop() settle each with a reason, and lets a
 * weak PC cap how many cold children run beside the warm one; the rest wait their turn, a person's own asks
 * first. A person's ask never waits long: it settles with a reason, so the caller can try elsewhere.
 */
import { PROVIDERS, type ProviderId } from '@shared/providers'
import type { RunCliStreamOpts } from './cli'
import type { DelayScheduler } from './infra/scheduler/timers'

/** The longest a person's ask waits for a free place (less when its own idle budget is shorter). */
export const PERSON_WAIT_MS = 20_000
const busy = (id: ProviderId): string =>
  `${PROVIDERS[id].label}: busy with other answers on this computer. Ask again in a moment.`

type Handle = { abort: () => void }
/** `background`: nobody pressed for this answer (coach, recap, summary), so a person's own ask goes first. */
export type QueuedAsk = RunCliStreamOpts & { background?: boolean }
interface Entry {
  opts: QueuedAsk
  inner: Handle | null
  waited: boolean
  over: boolean
  cancelWait?: () => void
}

export class ColdAsks {
  private readonly queue: Entry[] = []
  private readonly running = new Set<Entry>()

  constructor(
    private readonly start: (opts: RunCliStreamOpts) => Handle,
    private readonly limit: () => number,
    /** The warm child, if it can take this ask now: faster than one more cold start. */
    private readonly warm: (opts: RunCliStreamOpts) => Handle | null,
    private readonly timer: DelayScheduler
  ) {}

  get count(): number {
    return this.running.size
  }

  run(opts: QueuedAsk): Handle {
    const entry: Entry = { opts, inner: null, waited: false, over: false }
    const behind = opts.background ? -1 : this.queue.findIndex((e) => e.opts.background)
    this.queue.splice(behind < 0 ? this.queue.length : behind, 0, entry)
    this.drain()
    if (!opts.background && this.queue.includes(entry)) this.limitWait(entry)
    return {
      abort: () => {
        if (entry.over) return
        this.remove(entry)
        entry.inner?.abort()
        this.drainSoon()
      }
    }
  }

  /**
   * After an abort, drain only once the caller has finished: a question that steps up aborts its cheap leg and
   * asks again in the same turn, and must not lose its place to a background ask in between.
   */
  drainSoon(): void {
    queueMicrotask(() => this.drain())
  }

  private limitWait(entry: Entry): void {
    entry.cancelWait = this.timer(
      () => {
        this.remove(entry)
        entry.opts.handlers.onError(busy(entry.opts.providerId))
        this.drain()
      },
      Math.min(entry.opts.idleMs ?? PERSON_WAIT_MS, PERSON_WAIT_MS)
    )
  }

  /** Start what can start now: a person's asks first, then oldest first. */
  drain(): void {
    for (let entry = this.queue[0]; entry; entry = this.queue[0]) {
      // Only an ask that had to wait: one that just came from the warm child must not bounce back to it.
      const warm = entry.waited ? this.warm(entry.opts) : null
      if (!warm && this.running.size >= this.limit()) {
        entry.waited = true
        return
      }
      this.queue.shift()
      entry.cancelWait?.()
      if (warm) entry.inner = warm
      else this.spawn(entry)
    }
  }

  /** End the asks held here with `message`: all of them, or only one provider's. */
  stop(message: string, only?: ProviderId): void {
    const all = [...this.running, ...this.queue].filter((e) => !only || e.opts.providerId === only)
    for (const entry of all) this.remove(entry)
    for (const entry of all) {
      entry.inner?.abort()
      entry.opts.handlers.onError(message)
    }
  }

  private spawn(entry: Entry): void {
    this.running.add(entry)
    const handlers = entry.opts.handlers
    const settle = (emit: () => void): void => {
      if (entry.over) return
      this.remove(entry)
      emit()
      this.drain()
    }
    entry.inner = this.start({
      ...entry.opts,
      handlers: {
        ...handlers,
        onDone: (meta) => settle(() => handlers.onDone(meta)),
        onError: (message) => settle(() => handlers.onError(message))
      }
    })
  }

  private remove(entry: Entry): void {
    entry.over = true
    entry.cancelWait?.()
    this.running.delete(entry)
    const at = this.queue.indexOf(entry)
    if (at >= 0) this.queue.splice(at, 1)
  }
}
