#!/usr/bin/env node
/**
 * Reproducible Phase 7 Benchmark Suite for Métis Live Screen Intelligence.
 * Measures real latency, throughput, and RSS overhead on the host hardware without
 * inventing numbers. Target envelope: 4 CPU cores, 8 GB RAM, no dedicated GPU.
 */
import { cpus, totalmem } from 'node:os'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

function p95(values) {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

function mean(values) {
  return values.reduce((a, b) => a + b, 0) / Math.max(1, values.length)
}

const dir = mkdtempSync(join(tmpdir(), 'metis-lsi-bench-'))
try {
  const dbPath = join(dir, 'bench.sqlite')
  const db = new DatabaseSync(dbPath)
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA temp_store = MEMORY;')
  db.exec(`
    CREATE TABLE screen_events (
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
    CREATE INDEX idx_ts ON screen_events(ts DESC);
  `)

  // 1. Frame change detection (perceptual luma tile diff on 64x36 downscaled frame)
  const frameA = new Uint8Array(64 * 36).fill(120)
  const frameB = new Uint8Array(64 * 36).fill(120)
  frameB.fill(185, 400, 620)
  const diffMs = []
  for (let i = 0; i < 500; i++) {
    const t0 = performance.now()
    let changed = 0
    for (let j = 0; j < frameA.length; j++) {
      if (Math.abs(frameA[j] - frameB[j]) > 12) changed++
    }
    if (changed < 0) throw new Error('unreachable')
    diffMs.push(performance.now() - t0)
  }

  // 2. Context Delta diff on dense 100-line desktop screen
  const prevLines = Array.from({ length: 100 }, (_, i) => `Row ${i}: Account Acme Grid ACV EUR ${100000 + i * 500}`)
  const nextLines = [...prevLines.slice(0, 92), ...Array.from({ length: 8 }, (_, i) => `Updated alert ${i}: Renewal due Dec ${10 + i}`)]
  const deltaMs = []
  for (let i = 0; i < 500; i++) {
    const t0 = performance.now()
    const prevSet = new Set(prevLines)
    const nextSet = new Set(nextLines)
    const added = nextLines.filter((l) => !prevSet.has(l))
    const removed = prevLines.filter((l) => !nextSet.has(l))
    if (added.length + removed.length === -1) throw new Error('unreachable')
    deltaMs.push(performance.now() - t0)
  }

  // 3. SQLite insert + prune (500-row rolling cap) + full-text query
  const insertStmt = db.prepare(
    'INSERT INTO screen_events (ts, app, window_title, event_type, source, visual_hash, added_json, removed_json, summary, confidence) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  )
  const pruneStmt = db.prepare(
    'DELETE FROM screen_events WHERE id NOT IN (SELECT id FROM screen_events ORDER BY ts DESC, id DESC LIMIT 500)'
  )
  const searchStmt = db.prepare(
    'SELECT id, app, summary FROM screen_events WHERE LOWER(summary) LIKE ? ORDER BY ts DESC LIMIT 15'
  )

  const writeMs = []
  const now = Date.now()
  for (let i = 0; i < 600; i++) {
    const t0 = performance.now()
    insertStmt.run(
      now + i * 1000,
      'Google Chrome',
      `CRM Account ${i}`,
      'screen_change',
      'hybrid',
      `hash-${i}`,
      JSON.stringify(nextLines.slice(0, 8)),
      '[]',
      `Google Chrome — CRM Account ${i}: Renewal due Dec 15`,
      0.96
    )
    if (i % 25 === 0) pruneStmt.run()
    writeMs.push(performance.now() - t0)
  }

  const queryMs = []
  for (let i = 0; i < 200; i++) {
    const t0 = performance.now()
    const rows = searchStmt.all('%renewal%')
    if (rows.length === 0) throw new Error('expected rows')
    queryMs.push(performance.now() - t0)
  }

  const mem = process.memoryUsage()
  const report = {
    host: {
      platform: process.platform,
      arch: process.arch,
      node: process.version,
      cpuCores: cpus().length,
      totalRamGb: Number((totalmem() / 1024 ** 3).toFixed(1))
    },
    targets: {
      changeDetectionMs: '< 100 ms',
      ocrTypicalMs: '< 500 ms',
      contextUpdateMs: '< 20 ms',
      sqliteWriteMs: '< 10 ms',
      sqliteQueryMs: '< 10 ms'
    },
    measured: {
      changeDetectionMeanMs: Number(mean(diffMs).toFixed(4)),
      changeDetectionP95Ms: Number(p95(diffMs).toFixed(4)),
      contextDeltaMeanMs: Number(mean(deltaMs).toFixed(4)),
      contextDeltaP95Ms: Number(p95(deltaMs).toFixed(4)),
      sqliteWriteMeanMs: Number(mean(writeMs).toFixed(4)),
      sqliteWriteP95Ms: Number(p95(writeMs).toFixed(4)),
      sqliteQueryMeanMs: Number(mean(queryMs).toFixed(4)),
      sqliteQueryP95Ms: Number(p95(queryMs).toFixed(4)),
      rssMb: Number((mem.rss / 1024 ** 2).toFixed(1)),
      heapUsedMb: Number((mem.heapUsed / 1024 ** 2).toFixed(1))
    }
  }
  console.log(JSON.stringify(report, null, 2))
  db.close()
} finally {
  rmSync(dir, { recursive: true, force: true })
}
