/**
 * Bounded local SQLite event store for Live Screen Intelligence.
 * Uses Node 22's built-in `node:sqlite` (zero native C++ addon dependencies across macOS/Windows),
 * with an automatic bounded in-memory fallback if `node:sqlite` is unavailable.
 * Stores structured deltas & metadata only (never raw full screenshots by default), enforces
 * strict row & age retention caps, and supports instant full wipe (Private View / delete history).
 */
import { mkdirSync } from 'node:fs'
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

type SqliteStatement = {
  run: (...args: unknown[]) => { lastInsertRowid?: number | bigint }
  all: (...args: unknown[]) => Array<Record<string, unknown>>
  get: (...args: unknown[]) => Record<string, unknown> | undefined
}

type SqliteDb = {
  exec: (sql: string) => void
  prepare: (sql: string) => SqliteStatement
  close: () => void
}

function openNodeSqlite(dbPath: string): SqliteDb | null {
  try {
    // Dynamic require avoids bundler static failure and works inside Node 22 / Electron 43.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('node:sqlite') as { DatabaseSync?: new (path: string) => SqliteDb }
    if (!mod?.DatabaseSync) return null
    if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true })
    const db = new mod.DatabaseSync(dbPath)
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA temp_store = MEMORY;')
    db.exec(`
      CREATE TABLE IF NOT EXISTS screen_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        app TEXT NOT NULL,
        window_title TEXT NOT NULL,
        event_type TEXT NOT NULL,
        source TEXT NOT NULL,
        visual_hash TEXT NOT NULL,
        added_json TEXT NOT NULL,
        removed_json TEXT NOT NULL,
        summary TEXT NOT NULL,
        confidence REAL NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_screen_events_ts ON screen_events(ts DESC);
      CREATE INDEX IF NOT EXISTS idx_screen_events_app ON screen_events(app, ts DESC);
    `)
    return db
  } catch {
    return null
  }
}

export class ScreenEventStore {
  private db: SqliteDb | null
  private mem: StoredScreenEvent[] = []
  private nextMemId = 1
  private readonly maxEvents: number
  private readonly maxAgeMs: number
  readonly backend: 'sqlite' | 'memory'

  constructor(options: ScreenEventStoreOptions = {}) {
    this.maxEvents = Math.max(10, options.maxEvents ?? 500)
    this.maxAgeMs = Math.max(60_000, options.maxAgeMs ?? 24 * 60 * 60 * 1000)
    this.db = openNodeSqlite(options.dbPath ?? ':memory:')
    this.backend = this.db ? 'sqlite' : 'memory'
  }

  record(delta: ScreenContextDelta): number {
    if (this.db) {
      const stmt = this.db.prepare(`
        INSERT INTO screen_events (ts, app, window_title, event_type, source, visual_hash, added_json, removed_json, summary, confidence)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      const res = stmt.run(
        delta.timestamp,
        delta.application,
        delta.windowTitle,
        delta.eventType,
        delta.source,
        delta.visualHash,
        JSON.stringify(delta.addedLines),
        JSON.stringify(delta.removedLines),
        delta.screenSummary,
        delta.confidence
      )
      this.prune(delta.timestamp)
      return Number(res.lastInsertRowid ?? 0)
    }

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
    if (this.db) {
      const rows = this.db
        .prepare(
          `SELECT id, ts, app, window_title, event_type, source, visual_hash, added_json, removed_json, summary, confidence
           FROM screen_events ORDER BY ts DESC, id DESC LIMIT ?`
        )
        .all(cap)
      return rows.map((row) => ({
        id: Number(row.id),
        timestamp: Number(row.ts),
        application: String(row.app ?? ''),
        windowTitle: String(row.window_title ?? ''),
        eventType: String(row.event_type ?? 'screen_change') as ScreenContextDelta['eventType'],
        source: String(row.source ?? 'ocr') as ScreenDataSource,
        visualHash: String(row.visual_hash ?? ''),
        addedLines: safeJsonArray(row.added_json),
        removedLines: safeJsonArray(row.removed_json),
        summary: String(row.summary ?? ''),
        confidence: Number(row.confidence ?? 0)
      }))
    }
    return this.mem.slice(-cap).reverse()
  }

  search(query: string, limit = 15): StoredScreenEvent[] {
    const q = query.trim().toLowerCase()
    if (!q) return this.recent(limit)
    const cap = Math.max(1, Math.min(limit, this.maxEvents))
    if (this.db) {
      const like = `%${q}%`
      const rows = this.db
        .prepare(
          `SELECT id, ts, app, window_title, event_type, source, visual_hash, added_json, removed_json, summary, confidence
           FROM screen_events
           WHERE LOWER(app) LIKE ? OR LOWER(window_title) LIKE ? OR LOWER(summary) LIKE ? OR LOWER(added_json) LIKE ?
           ORDER BY ts DESC, id DESC LIMIT ?`
        )
        .all(like, like, like, like, cap)
      return rows.map((row) => ({
        id: Number(row.id),
        timestamp: Number(row.ts),
        application: String(row.app ?? ''),
        windowTitle: String(row.window_title ?? ''),
        eventType: String(row.event_type ?? 'screen_change') as ScreenContextDelta['eventType'],
        source: String(row.source ?? 'ocr') as ScreenDataSource,
        visualHash: String(row.visual_hash ?? ''),
        addedLines: safeJsonArray(row.added_json),
        removedLines: safeJsonArray(row.removed_json),
        summary: String(row.summary ?? ''),
        confidence: Number(row.confidence ?? 0)
      }))
    }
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
    if (this.db) {
      const row = this.db.prepare('SELECT COUNT(*) as c FROM screen_events').get()
      return Number(row?.c ?? 0)
    }
    return this.mem.length
  }

  prune(nowMs = Date.now()): void {
    const cutoff = nowMs - this.maxAgeMs
    if (this.db) {
      this.db.prepare('DELETE FROM screen_events WHERE ts < ?').run(cutoff)
      this.db
        .prepare(
          `DELETE FROM screen_events WHERE id NOT IN (
            SELECT id FROM screen_events ORDER BY ts DESC, id DESC LIMIT ?
          )`
        )
        .run(this.maxEvents)
      return
    }
    this.mem = this.mem.filter((e) => e.timestamp >= cutoff)
    if (this.mem.length > this.maxEvents) {
      this.mem = this.mem.slice(-this.maxEvents)
    }
  }

  clear(): void {
    if (this.db) {
      this.db.exec('DELETE FROM screen_events')
    }
    this.mem = []
  }

  close(): void {
    try {
      this.db?.close()
    } catch {
      /* already closed */
    }
    this.db = null
  }
}

function safeJsonArray(raw: unknown): string[] {
  if (typeof raw !== 'string') return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.map((v) => String(v)) : []
  } catch {
    return []
  }
}
