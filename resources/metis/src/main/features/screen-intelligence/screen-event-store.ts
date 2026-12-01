/**
 * Strictly in-memory bounded event store for Live Screen Intelligence.
 * Zero-SQL, zero-disk architecture (compliant with AUDIT-10 and screen privacy invariants:
 * screen OCR text is NEVER written to disk). Holds only bounded in-memory structured deltas
 * and supports instant full wipe when Private View turns on or history is cleared.
 */
import type { ScreenContextDelta, ScreenDataSource } from './context-delta'

export interface StoredScreenEvent {
  id: number
  timestamp: number
  application: string
  windowTitle: string
  eventType: ScreenContextDelta['eventType']
  source: ScreenDataSource
  visualHash: string
  addedLines: string[]
  removedLines: string[]
  summary: string
  confidence: number
}

export interface ScreenEventStoreOptions {
  /** Ignored for disk I/O: screen events stay strictly in memory to guarantee zero screen text on disk. */
  dbPath?: string
  /** Hard row cap to guarantee bounded RAM on 8 GB machines. */
  maxEvents?: number
  /** Hard retention age in ms (default 24h). */
  maxAgeMs?: number
}

export class ScreenEventStore {
  private mem: StoredScreenEvent[] = []
  private nextMemId = 1
  private readonly maxEvents: number
  private readonly maxAgeMs: number
  readonly backend = 'memory' as const

  constructor(options: ScreenEventStoreOptions = {}) {
    this.maxEvents = Math.max(10, options.maxEvents ?? 500)
    this.maxAgeMs = Math.max(60_000, options.maxAgeMs ?? 24 * 60 * 60 * 1000)
  }

  record(delta: ScreenContextDelta): number {
    const id = this.nextMemId++
    this.mem.push({
      id,
      timestamp: delta.timestamp,
      application: delta.application,
      windowTitle: delta.windowTitle,
      eventType: delta.eventType,
      source: delta.source,
      visualHash: delta.visualHash,
      addedLines: [...delta.addedLines],
      removedLines: [...delta.removedLines],
      summary: delta.screenSummary,
      confidence: delta.confidence
    })
    this.prune(delta.timestamp)
    return id
  }

  recent(limit = 20): StoredScreenEvent[] {
    const cap = Math.max(1, Math.min(limit, this.maxEvents))
    return this.mem.slice(-cap).reverse()
  }

  search(query: string, limit = 15): StoredScreenEvent[] {
    const q = query.trim().toLowerCase()
    if (!q) return this.recent(limit)
    const cap = Math.max(1, Math.min(limit, this.maxEvents))
    return this.mem
      .filter(
        (e) =>
          e.application.toLowerCase().includes(q) ||
          e.windowTitle.toLowerCase().includes(q) ||
          e.summary.toLowerCase().includes(q) ||
          e.addedLines.some((l) => l.toLowerCase().includes(q))
      )
      .slice(-cap)
      .reverse()
  }

  prune(nowMs: number = Date.now()): void {
    const cutoff = nowMs - this.maxAgeMs
    this.mem = this.mem.filter((e) => e.timestamp >= cutoff)
    if (this.mem.length > this.maxEvents) {
      this.mem = this.mem.slice(this.mem.length - this.maxEvents)
    }
  }

  count(): number {
    return this.mem.length
  }

  clear(): void {
    this.mem = []
  }

  close(): void {
    this.mem = []
  }
}
