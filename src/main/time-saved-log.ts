/**
 * time-saved-log.ts — append-only local event log for honest time-saved sensors.
 *
 * File: <userData>/time-saved.jsonl
 * One JSON object per line, appended. It keeps no name or path of a meeting or note: `ids` holds a short hash of the
 * file name, which is only an identity. The one rewrite converts lines of earlier versions (hashLoggedNames). A read
 * that hits a corrupt line skips that line rather than inventing totals. Fail closed on write: the caller gets
 * { ok: false }, the UI does not mint a fake minute to stay pretty.
 */

import { createHash } from 'node:crypto'
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { app } from 'electron'
import {
  TIME_SAVED_CONNECTORS,
  TIME_SAVED_EVENT_KINDS,
  totalsFromEvents,
  type TimeSavedConnector,
  type TimeSavedEvent,
  type TimeSavedEventKind,
  type TimeSavedEventTotals
} from '@shared/time-saved-events'
import { diskIsSlow, onceDiskAnswers } from './infra/storage/disk-answers'
import { auditLog, mainLog } from './logger'

const KINDS = new Set<string>(TIME_SAVED_EVENT_KINDS)
const CONNECTORS = new Set<string>(TIME_SAVED_CONNECTORS)

export function timeSavedLogPath(): string {
  return join(app.getPath('userData'), 'time-saved.jsonl')
}

function isEvent(v: unknown): v is TimeSavedEvent {
  if (!v || typeof v !== 'object') return false
  const e = v as Record<string, unknown>
  if (!KINDS.has(String(e.kind))) return false
  if (typeof e.timestamp !== 'number' || !Number.isFinite(e.timestamp)) return false
  if (typeof e.estimatedMinutes !== 'number' || !Number.isFinite(e.estimatedMinutes) || e.estimatedMinutes < 0) {
    return false
  }
  if (e.connector != null && !CONNECTORS.has(String(e.connector))) return false
  return true
}

const NAME_HASH = /^[0-9a-f]{16}$/

/** A meeting's and a note's file name holds its title: only a short hash of it is kept. */
function withoutNames(ids: TimeSavedEvent['ids']): TimeSavedEvent['ids'] {
  if (!ids) return ids
  const out = { ...ids }
  for (const key of ['meeting', 'note'] as const) {
    const value = out[key]
    if (typeof value === 'string' && !NAME_HASH.test(value)) {
      out[key] = createHash('sha256').update(basename(value)).digest('hex').slice(0, 16)
    }
  }
  return out
}

/** A line with no readable record counts for nothing and may hold a name: it is dropped. */
function convertLine(line: string): string[] {
  if (!line.trim()) return [line]
  const event = parseTimeSavedLine(line)
  if (!event) return []
  const ids = withoutNames(event.ids)
  return [JSON.stringify(ids) === JSON.stringify(event.ids) ? line : JSON.stringify({ ...event, ids })]
}

/** Takes the names out of lines written by earlier versions. Run after the start; a converted log is left as it is. */
export async function hashLoggedNames(filePath = timeSavedLogPath()): Promise<void> {
  const temp = `${filePath}.tmp`
  try {
    // An event appended while the copy is written would be lost: then start over.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const raw = await readFile(filePath)
      const text = raw.toString('utf8')
      let next = text.split('\n').flatMap(convertLine).join('\n')
      // The next event is appended as its own line, also when the last one was cut short and dropped.
      if (next && !next.endsWith('\n')) next += '\n'
      if (next === text) return
      await writeFile(temp, next, 'utf8')
      // Nothing is awaited between the look and the swap, so no append and no erase can come in between.
      if (statSync(filePath).size !== raw.length) continue
      renameSync(temp, filePath)
      return
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
      mainLog.warn('[time-saved] could not convert the event log', e instanceof Error ? e.message : String(e))
    }
  } finally {
    await rm(temp, { force: true }).catch(() => undefined)
  }
}

export function parseTimeSavedLine(line: string): TimeSavedEvent | null {
  const trimmed = line.trim()
  if (!trimmed) return null
  try {
    const parsed: unknown = JSON.parse(trimmed)
    return isEvent(parsed) ? parsed : null
  } catch {
    return null
  }
}

export async function readTimeSavedEvents(filePath = timeSavedLogPath()): Promise<TimeSavedEvent[]> {
  let raw = ''
  try {
    raw = await readFile(filePath, 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
      mainLog.warn('[time-saved] could not read event log', e instanceof Error ? e.message : String(e))
    }
    return []
  }
  const out: TimeSavedEvent[] = []
  for (const line of raw.split('\n')) {
    const ev = parseTimeSavedLine(line)
    if (ev) out.push(ev)
  }
  return out
}

export async function summarizeTimeSaved(
  filePath = timeSavedLogPath()
): Promise<TimeSavedEventTotals & { recent: TimeSavedEvent[] }> {
  const events = await readTimeSavedEvents(filePath)
  return { ...totalsFromEvents(events), recent: events.slice(-8).reverse() }
}

/** Events held back while the disk is slow. */
let held = 0

function writeEvent(
  dest: string,
  record: TimeSavedEvent
): { ok: true; event: TimeSavedEvent } | { ok: false; error: string } {
  try {
    mkdirSync(dirname(dest), { recursive: true })
    appendFileSync(dest, `${JSON.stringify(record)}\n`, 'utf8')
    auditLog('time-saved.event', {
      kind: record.kind,
      estimatedMinutes: record.estimatedMinutes,
      connector: record.connector
    })
    return { ok: true, event: record }
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Could not write the time-saved log.'
    mainLog.warn('[time-saved] append failed', msg)
    return { ok: false, error: `Could not write the time-saved log. ${msg}` }
  }
}

export function appendTimeSavedEvent(
  event: Omit<TimeSavedEvent, 'timestamp'> & { timestamp?: number },
  filePath?: string
): { ok: true; event: TimeSavedEvent } | { ok: false; error: string } {
  const kind = event.kind as TimeSavedEventKind
  if (!KINDS.has(kind)) return { ok: false, error: 'Unknown time-saved event kind.' }
  const estimatedMinutes =
    Number.isFinite(event.estimatedMinutes) && event.estimatedMinutes > 0 ? event.estimatedMinutes : 0
  if (estimatedMinutes <= 0) return { ok: false, error: 'Refusing to record a zero or invented estimate.' }
  const connector = (event.connector ?? 'none') as TimeSavedConnector
  if (!CONNECTORS.has(connector)) return { ok: false, error: 'Unknown connector.' }
  const record: TimeSavedEvent = {
    kind,
    timestamp: event.timestamp ?? Date.now(),
    estimatedMinutes,
    connector,
    ids: withoutNames(event.ids)
  }
  const dest = filePath ?? timeSavedLogPath()
  // Like the audit log: an event waits while the disk is slow, and the ones after it keep their order. The end of the
  // app writes what still waits (logger.ts finishLog).
  if (!(held || diskIsSlow())) return writeEvent(dest, record)
  held += 1
  onceDiskAnswers(dest, () => {
    held -= 1
    writeEvent(dest, record)
  })
  return { ok: true, event: record }
}
