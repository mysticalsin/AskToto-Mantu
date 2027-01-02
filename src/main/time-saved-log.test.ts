import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => join(tmpdir(), 'metis-time-saved-test') }
}))
vi.mock('./logger', () => ({
  auditLog: vi.fn(),
  mainLog: { warn: vi.fn(), error: vi.fn() }
}))

import {
  appendTimeSavedEvent,
  hashLoggedNames,
  parseTimeSavedLine,
  readTimeSavedEvents,
  summarizeTimeSaved
} from './time-saved-log'

function tmpLog(): string {
  return join(mkdtempSync(join(tmpdir(), 'ts-log-')), 'time-saved.jsonl')
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('append-only event log', () => {
  it('appends a real note-taking estimate and refuses a zero', async () => {
    const file = tmpLog()
    const ok = appendTimeSavedEvent({ kind: 'note-taking', estimatedMinutes: 3, ids: { meeting: 'a.md' } }, file)
    expect(ok.ok).toBe(true)
    const no = appendTimeSavedEvent({ kind: 'note-taking', estimatedMinutes: 0 }, file)
    expect(no.ok).toBe(false)
    const events = await readTimeSavedEvents(file)
    expect(events).toHaveLength(1)
    expect(events[0].estimatedMinutes).toBe(3)
    expect(readFileSync(file, 'utf8').trim().split('\n')).toHaveLength(1)
  })

  it('skips a corrupt line instead of inventing totals', async () => {
    const file = tmpLog()
    writeFileSync(
      file,
      [
        JSON.stringify({ kind: 'email-summary', timestamp: 1, estimatedMinutes: 4 }),
        'not-json',
        JSON.stringify({ kind: 'mcp-push', timestamp: 2, estimatedMinutes: 3, connector: 'outlook' })
      ].join('\n') + '\n',
      'utf8'
    )
    const s = await summarizeTimeSaved(file)
    expect(s.savedMinutes).toBe(7)
    expect(s.events).toBe(2)
    expect(s.recent[0].kind).toBe('mcp-push')
  })
})

describe('no meeting name in the log', () => {
  const path = '/meetings/2026-01-02_weekly-planning.md'

  it('keeps a short hash of the file name, not the name or the path', async () => {
    const file = tmpLog()
    appendTimeSavedEvent({ kind: 'note-taking', estimatedMinutes: 3, ids: { meeting: path } }, file)
    expect(readFileSync(file, 'utf8')).not.toContain('weekly-planning')
    expect((await readTimeSavedEvents(file))[0]!.ids?.meeting).toMatch(/^[0-9a-f]{16}$/)
  })

  it('converts the lines of earlier versions once and keeps the totals', async () => {
    const file = tmpLog()
    const old = { kind: 'note-taking', timestamp: 1, estimatedMinutes: 3, ids: { meeting: path } }
    writeFileSync(file, `${JSON.stringify(old)}\n`, 'utf8')
    appendTimeSavedEvent({ kind: 'second-brain', estimatedMinutes: 2, ids: { meeting: path } }, file)

    await hashLoggedNames(file)

    const converted = readFileSync(file, 'utf8')
    expect(converted).not.toContain('weekly-planning')
    const [first, second] = await readTimeSavedEvents(file)
    expect(first!.ids?.meeting).toBe(second!.ids?.meeting)
    expect((await summarizeTimeSaved(file)).savedMinutes).toBe(5)
    await hashLoggedNames(file)
    expect(readFileSync(file, 'utf8')).toBe(converted)
  })
})

describe('a log whose last line was cut short', () => {
  it('keeps the next event on a line of its own', async () => {
    const file = tmpLog()
    const whole = { kind: 'note-taking', timestamp: 1, estimatedMinutes: 3 }
    writeFileSync(file, `${JSON.stringify(whole)}\n{"kind":"note-ta`, 'utf8')

    await hashLoggedNames(file)
    appendTimeSavedEvent({ kind: 'second-brain', estimatedMinutes: 5 }, file)
    await hashLoggedNames(file)

    expect((await summarizeTimeSaved(file)).savedMinutes).toBe(8)
  })
})

describe('parseTimeSavedLine', () => {
  it('rejects an unknown kind or a negative estimate', () => {
    expect(parseTimeSavedLine(JSON.stringify({ kind: 'vanity', timestamp: 1, estimatedMinutes: 9 }))).toBeNull()
    expect(parseTimeSavedLine(JSON.stringify({ kind: 'note-taking', timestamp: 1, estimatedMinutes: -4 }))).toBeNull()
  })
})
