/**
 * The one-shot CLI asks WarmCli starts itself. Holding them lets stop() settle each with a reason, and lets a
 * weak PC cap how many cold children run beside the warm one; the rest wait their turn.
 */
import type { RunCliStreamOpts } from './cli'

type Handle = { abort: () => void }
interface Entry {
  opts: RunCliStreamOpts
  inner: Handle | null
  waited: boolean
  over: boolean
}

export class ColdAsks {
  private readonly queue: Entry[] = []
  private readonly running = new Set<Entry>()

  constructor(
    private readonly start: (opts: RunCliStreamOpts) => Handle,
    private readonly limit: () => number,
    /** The warm child, if it can take this ask now: faster than one more cold start. */
    private readonly warm: (opts: RunCliStreamOpts) => Handle | null
  ) {}

  get count(): number {
    return this.running.size
  }

  run(opts: RunCliStreamOpts): Handle {
    const entry: Entry = { opts, inner: null, waited: false, over: false }
    this.queue.push(entry)
    this.drain()
    return {
      abort: () => {
        if (entry.over) return
        this.remove(entry)
        entry.inner?.abort()
        this.drain()
      }
    }
  }

  /** Start what can start now, oldest first. */
  drain(): void {
    for (let entry = this.queue[0]; entry; entry = this.queue[0]) {
      // Only an ask that had to wait: one that just came from the warm child must not bounce back to it.
      const warm = entry.waited ? this.warm(entry.opts) : null
      if (!warm && this.running.size >= this.limit()) {
        entry.waited = true
        return
      }
      this.queue.shift()
      if (warm) entry.inner = warm
      else this.spawn(entry)
    }
  }

  /** End every ask held here with `message`. */
  stop(message: string): void {
    const all = [...this.running, ...this.queue.splice(0)]
    this.running.clear()
    for (const entry of all) entry.over = true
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
    this.running.delete(entry)
    const at = this.queue.indexOf(entry)
    if (at >= 0) this.queue.splice(at, 1)
  }
}
