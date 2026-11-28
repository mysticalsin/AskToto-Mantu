import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { runNightly } from '../cron'
import { migratedDb, sqliteD1 } from '../test-d1'
import { memoryStore } from '../store'
import {
  DIAGNOSTICS_CLOSED_MS,
  DIAGNOSTICS_OPEN_MS,
  REPORT_RETAIN_MS,
  SCREENSHOT_RETAIN_MS,
  decideFeedback,
  getFeedback,
  getFeedbackBlob,
  insertFeedback,
  listFeedback,
  purgeFeedback,
  setFeedbackTicket,
  type FeedbackInsert
} from './store'

const DAY = 24 * 60 * 60 * 1000
const NOW = 1_800_000_000_000

const SCHEMA = `CREATE TABLE IF NOT EXISTS feedback_reports (
  id TEXT PRIMARY KEY, device_id TEXT NOT NULL, license_jti TEXT, received_at INTEGER NOT NULL,
  kind TEXT NOT NULL, text TEXT NOT NULL, app_version TEXT NOT NULL, platform TEXT NOT NULL,
  arch TEXT NOT NULL, os_version TEXT NOT NULL, crash_json TEXT,
  status TEXT NOT NULL DEFAULT 'new',            -- new | validated | rejected | ticketed
  severity INTEGER, owner_title TEXT, owner_note TEXT, decided_at INTEGER,
  ticket_id INTEGER, ticket_url TEXT, ticket_error TEXT, purge_after INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS feedback_reports_status ON feedback_reports(status, received_at);
CREATE TABLE IF NOT EXISTS feedback_blobs (
  report_id TEXT NOT NULL, kind TEXT NOT NULL,   -- diagnostics | screenshot
  body TEXT NOT NULL, bytes INTEGER NOT NULL, purge_after INTEGER NOT NULL, PRIMARY KEY (report_id, kind));`

function row(id: string, over: Partial<FeedbackInsert> = {}): FeedbackInsert {
  return {
    id,
    deviceId: 'device-feedback-0001',
    licenseJti: null,
    receivedAt: NOW,
    kind: 'bug',
    text: 'The overlay froze after a click.',
    appVersion: '2.20.0',
    platform: 'darwin',
    arch: 'arm64',
    osVersion: '15.0',
    crashJson: null,
    purgeAfter: NOW + REPORT_RETAIN_MS,
    diagnostics: {
      body: '{"files":[{"name":"app.log","text":"boot-sequence-line"}]}',
      bytes: 54,
      purgeAfter: NOW + DIAGNOSTICS_OPEN_MS
    },
    screenshot: { body: 'AAAA', bytes: 3, purgeAfter: NOW + SCREENSHOT_RETAIN_MS },
    ...over
  }
}

describe('feedback schema and retention', () => {
  it('names the plan 4.6 periods and stores the plan 4.2 tables in both schema files', () => {
    expect(SCREENSHOT_RETAIN_MS).toBe(30 * DAY)
    expect(DIAGNOSTICS_CLOSED_MS).toBe(30 * DAY)
    expect(DIAGNOSTICS_OPEN_MS).toBe(90 * DAY)
    expect(REPORT_RETAIN_MS).toBe(180 * DAY)
    const schema = readFileSync(join(__dirname, '../../schema.sql'), 'utf8')
    const alter = readFileSync(join(__dirname, '../../schema-alter.sql'), 'utf8')
    expect(schema).toContain(SCHEMA)
    expect(alter).toContain(SCHEMA)
  })

  it('lists without blobs, loads one report with diagnostics, and inserts idempotently', async () => {
    const raw = migratedDb()
    const db = sqliteD1(raw)
    const id = '11111111-1111-4111-8111-000000000001'
    expect((await insertFeedback(db, row(id))).inserted).toBe(true)
    expect((await insertFeedback(db, row(id, { text: 'second' }))).inserted).toBe(false)
    const listed = await listFeedback(db, 'new')
    expect(listed).toHaveLength(1)
    expect(JSON.stringify(listed)).not.toContain('AAAA')
    expect(JSON.stringify(listed)).not.toContain('boot-sequence-line')
    expect(JSON.stringify(listed)).not.toContain('device-feedback-0001')
    expect(listed[0]).toMatchObject({ id, kind: 'bug', appVersion: '2.20.0', platform: 'darwin', status: 'new' })
    const detail = await getFeedback(db, id)
    expect(detail?.text).toContain('overlay froze')
    expect(detail?.diagnostics).toContain('boot-sequence-line')
    expect(detail?.hasScreenshot).toBe(true)
    expect(JSON.stringify(detail)).not.toContain('AAAA')
    expect(await getFeedbackBlob(db, id, 'screenshot')).toMatchObject({ body: 'AAAA' })
    expect(await getFeedback(db, '11111111-1111-4111-8111-000000000099')).toBeNull()
  })

  it('purges each plan period and leaves younger rows', async () => {
    const raw = migratedDb()
    const db = sqliteD1(raw)
    const oldId = '11111111-1111-4111-8111-00000000000a'
    const youngId = '11111111-1111-4111-8111-00000000000b'
    const shotId = '11111111-1111-4111-8111-00000000000c'
    await insertFeedback(db, row(oldId, { purgeAfter: NOW - 1, receivedAt: NOW - REPORT_RETAIN_MS - DAY }))
    await insertFeedback(db, row(youngId))
    await insertFeedback(
      db,
      row(shotId, {
        screenshot: { body: 'BBBB', bytes: 3, purgeAfter: NOW - 1 },
        diagnostics: {
          body: '{"files":[{"name":"app.log","text":"keep-me"}]}',
          bytes: 40,
          purgeAfter: NOW + DAY
        }
      })
    )
    const purged = await purgeFeedback(db, NOW)
    expect(purged.reports).toBe(1)
    expect(await getFeedback(db, oldId)).toBeNull()
    expect(await getFeedbackBlob(db, oldId, 'diagnostics')).toBeNull()
    expect(await getFeedback(db, youngId)).not.toBeNull()
    expect(await getFeedbackBlob(db, youngId, 'screenshot')).not.toBeNull()
    expect(await getFeedbackBlob(db, youngId, 'diagnostics')).not.toBeNull()
    expect(await getFeedback(db, shotId)).not.toBeNull()
    expect(await getFeedbackBlob(db, shotId, 'screenshot')).toBeNull()
    expect(await getFeedbackBlob(db, shotId, 'diagnostics')).not.toBeNull()
  })

  it('reject and ticket shorten diagnostics retention; a second decision does not move the row', async () => {
    const db = sqliteD1(migratedDb())
    const id = '11111111-1111-4111-8111-00000000000d'
    await insertFeedback(db, row(id))
    const decided = NOW + 1000
    const first = await decideFeedback(db, id, { action: 'reject', note: 'not a bug', now: decided })
    expect(first).toMatchObject({ status: 'rejected' })
    const again = await decideFeedback(db, id, {
      action: 'validate',
      severity: 1,
      title: 'nope',
      note: null,
      now: decided + 5
    })
    expect(again).toMatchObject({ status: 'rejected' })
    const blob = await getFeedbackBlob(db, id, 'diagnostics')
    expect(blob?.purgeAfter).toBe(decided + DIAGNOSTICS_CLOSED_MS)
    const open = '11111111-1111-4111-8111-00000000000e'
    await insertFeedback(db, row(open))
    const blocked = await setFeedbackTicket(db, open, { ticketId: 42, ticketUrl: 'https://example.test/item/42' }, NOW)
    expect(blocked).toBe(false)
    await decideFeedback(db, open, { action: 'validate', severity: 3, title: 'Freeze', note: null, now: NOW })
    const ticketed = await setFeedbackTicket(db, open, { ticketId: 42, ticketUrl: 'https://example.test/item/42' }, NOW)
    expect(ticketed).toBe(true)
    const second = await setFeedbackTicket(
      db,
      open,
      { ticketId: 99, ticketUrl: 'https://example.test/item/99' },
      NOW + 1
    )
    expect(second).toBe(true)
    const stored = await getFeedback(db, open)
    expect(stored).toMatchObject({ status: 'ticketed', ticketId: 42 })
    expect((await getFeedbackBlob(db, open, 'diagnostics'))?.purgeAfter).toBe(NOW + DIAGNOSTICS_CLOSED_MS)
  })

  it('never moves diagnostics retention later than the stored purge_after', async () => {
    const db = sqliteD1(migratedDb())
    const dueAt = NOW - 1000
    const dueReject = '11111111-1111-4111-8111-0000000000b1'
    const dueTicket = '11111111-1111-4111-8111-0000000000b2'
    const soonReject = '11111111-1111-4111-8111-0000000000b3'
    const dueBlob = {
      body: '{"files":[{"name":"app.log","text":"due-line"}]}',
      bytes: 40,
      purgeAfter: dueAt
    }
    await insertFeedback(db, row(dueReject, { diagnostics: dueBlob }))
    await decideFeedback(db, dueReject, { action: 'reject', note: null, now: NOW })
    expect((await getFeedbackBlob(db, dueReject, 'diagnostics'))?.purgeAfter).toBe(dueAt)
    expect((await getFeedbackBlob(db, dueReject, 'screenshot'))?.purgeAfter).toBe(NOW + SCREENSHOT_RETAIN_MS)
    await insertFeedback(db, row(dueTicket, { diagnostics: dueBlob }))
    await decideFeedback(db, dueTicket, {
      action: 'validate',
      severity: 2,
      title: 'Due',
      note: null,
      now: NOW
    })
    await setFeedbackTicket(db, dueTicket, { ticketId: 7, ticketUrl: 'https://example.test/item/7' }, NOW)
    expect((await getFeedbackBlob(db, dueTicket, 'diagnostics'))?.purgeAfter).toBe(dueAt)
    await insertFeedback(
      db,
      row(soonReject, {
        diagnostics: {
          body: '{"files":[{"name":"app.log","text":"soon-line"}]}',
          bytes: 41,
          purgeAfter: NOW + DAY
        }
      })
    )
    await decideFeedback(db, soonReject, { action: 'reject', note: null, now: NOW })
    expect((await getFeedbackBlob(db, soonReject, 'diagnostics'))?.purgeAfter).toBe(NOW + DAY)
  })

  it('runNightly purges expired feedback and keeps a younger report', async () => {
    const raw = migratedDb()
    const db = sqliteD1(raw)
    const oldId = '11111111-1111-4111-8111-0000000000f1'
    const youngId = '11111111-1111-4111-8111-0000000000f2'
    await insertFeedback(db, row(oldId, { purgeAfter: NOW - 1 }))
    await insertFeedback(db, row(youngId))
    const log = vi.fn()
    await runNightly(memoryStore(), db, NOW, log)
    expect(await getFeedback(db, oldId)).toBeNull()
    expect(await getFeedback(db, youngId)).not.toBeNull()
    const purge = log.mock.calls
      .map((call) => call[0] as Record<string, unknown>)
      .find((line) => line.t === 'feedback-purge')
    expect(purge).toMatchObject({ t: 'feedback-purge', ok: true, reports: 1 })
    const dumped = JSON.stringify(purge)
    expect(dumped).not.toContain(oldId)
    expect(dumped).not.toContain('overlay froze')
    expect(dumped).not.toContain('device-feedback-0001')
  })
})
