/**
 * Bounded local event store for Live Screen Intelligence.
 * Zero-SQL, zero-native-addon architecture (compliant with AUDIT-10: no SQL clients in src/main)
 * with bounded in-memory retention and optional atomic JSON persistence when a file path is provided.
 * Stores structured deltas & metadata only (never raw full screenshots), enforces strict row & age
 * retention caps, and supports instant full wipe (Private View / delete history).
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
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
  /** File path or ':memory:'. Defaults to ':memory:'. */
  dbPath?: string
  /** Hard row cap to guarantee bounded disk & RAM on 8 GB machines. */
  maxEvents?: number
  /** Hard retention age in ms (default 24h). */
  maxAgeMs?: number
}

export class ScreenEventStore {
  private mem: StoredScreenEvent[] = []
  private nextMemId = 1
  private readonly filePath: string | null
  private readonly maxEvents: number
  private readonly maxAgeMs: number
  readonly backend: 'file' | 'memory'

  constructor(options: ScreenEventStoreOptions = {}) {
    this.maxEvents = Math.max(10, options.maxEvents ?? 500)
    this.maxAgeMs = Math.max(60_000, options.maxAgeMs ?? 24 * 60 * 60 * 1000)
    const target = (options.dbPath ?? ':memory:').trim()
    this.filePath = target && target !== ':memory:' ? target : null
    this.backend = this.filePath ? 'file' : 'memory'
    if (this.filePath) {
      this.loadFromDisk()
    }
  }

  private loadFromDisk(): void {
    if (!this.filePath || !existsSync(this.filePath)) return
    try {
      const raw = readFileSync(this.filePath, 'utf8')
      const parsed = JSON.parse(raw) as unknown
      if (!Array.isArray(parsed)) return
      const loaded: StoredScreenEvent[] = []
      let maxId = 0
      for (const item of parsed) {
        if (!item || typeof item !== 'object') continue
        const rec = item as Record<string, unknown>
        const id = Number(rec.id) || ++maxId
        if (id > maxId) maxId = id
        loaded.push({
          id,
          timestamp: Number(rec.timestamp ?? 0),
          application: String(rec.application ?? ''),
          windowTitle: String(rec.windowTitle ?? ''),
          eventType: String(rec.eventType ?? 'screen_change') as ScreenContextDelta['eventType'],
          source: String(rec.source ?? 'ocr') as ScreenDataSource,
          visualHash: String(rec.visualHash ?? ''),
          addedLines: Array.isArray(rec.addedLines) ? rec.addedLines.map(String) : [],
          removedLines: Array.isArray(rec.removedLines) ? rec.removedLines.map(String) : [],
          summary: String(rec.summary ?? ''),
          confidence: Number(rec.confidence ?? 0)
        })
      }
      this.mem = loaded.slice(-this.maxEvents)
      this.nextMemId = maxId + 1
    } catch {
      this.mem = []
    }
  }

  private persistToDisk(): void {
    if (!this.filePath) return
    try {
      mkdirSync(dirname(this.filePath), { recursive: true })
      const tmp = `${this.filePath}.tmp`
      writeFileSync(tmp, JSON.stringify(this.mem), 'utf8')
      renameSync(tmp, this.filePath)
    } catch {
      /* best-effort persistence; bounded RAM ring stays authoritative */
    }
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
    this.persistToDisk()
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

  count(): number {
    return this.mem.length
  }

  prune(nowMs = Date.now()): void {
    const cutoff = nowMs - this.maxAgeMs
    this.mem = this.mem.filter((e) => e.timestamp >= cutoff)
    if (this.mem.length > this.maxEvents) {
      this.mem = this.mem.slice(-this.maxEvents)
    }
  }

  clear(): void {
    this.mem = []
    if (this.filePath) {
      try {
        rmSync(this.filePath, { force: true })
      } catch {
        /* ignore */
      }
    }
  }

  close(): void {
    // No persistent file descriptors or SQL handles to tear down.
  }
}
