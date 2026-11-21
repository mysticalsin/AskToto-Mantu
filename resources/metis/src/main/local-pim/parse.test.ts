import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parseLocalPimStdout } from './parse'

const fixture = (name: string): string =>
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', name), 'utf8')

describe('parseLocalPimStdout (synthetic fixtures)', () => {
  it('parses an EventKit agenda and task, and drops every field that is not on the allowlist', () => {
    const parsed = parseLocalPimStdout(
      fixture('eventkit-ready.txt').replace(
        '"location":"Room 4"',
        '"location":"Room 4","notes":"private note","attendees":["a@b.c"],"email":"a@b.c"'
      )
    )
    expect(parsed).toEqual({
      ok: true,
      status: 'ok',
      agendaAccess: 'full',
      taskAccess: 'full',
      agenda: [
        {
          title: 'Design review',
          start: '2026-11-21T15:00:00.000Z',
          end: '2026-11-21T15:30:00.000Z',
          allDay: false,
          calendar: 'Outlook',
          sourceKind: 'exchange',
          location: 'Room 4'
        }
      ],
      tasks: [
        {
          title: 'Send the notes',
          due: '2026-11-21T18:00:00.000Z',
          list: 'Tasks',
          sourceKind: 'exchange'
        }
      ]
    })
    expect(JSON.stringify(parsed)).not.toContain('private note')
    expect(JSON.stringify(parsed)).not.toContain('a@b.c')
  })

  it('drops items that arrived with a permission refusal', () => {
    const parsed = parseLocalPimStdout(fixture('eventkit-denied.txt'))
    expect(parsed.status).toBe('permission-denied')
    expect(parsed.agenda).toEqual([])
    expect(parsed.tasks).toEqual([])
    expect(JSON.stringify(parsed)).not.toContain('Hidden meeting')
    expect(parsed.agendaAccess).toBe('denied')
    expect(parsed.taskAccess).toBe('not-determined')
  })

  it('strips control characters, caps the title, and maps an unknown source to other', () => {
    const long = 'A'.repeat(200)
    const parsed = parseLocalPimStdout(
      [
        '{"k":"status","v":"ok"}',
        '{"k":"access","side":"agenda","v":"full"}',
        `{"k":"agenda","title":"Hello\\n${long}","start":"2026-11-21T15:00:00.000Z","end":"not-a-date","allDay":false,"calendar":"Local","sourceKind":"imap","location":""}`,
        '{"k":"end"}'
      ].join('\n')
    )
    expect(parsed.ok).toBe(true)
    expect(parsed.agenda).toHaveLength(1)
    expect(parsed.agenda[0]?.title.startsWith('Hello ')).toBe(true)
    expect(parsed.agenda[0]?.title.length).toBeLessThanOrEqual(180)
    expect(parsed.agenda[0]?.title).not.toContain('\n')
    expect(parsed.agenda[0]?.end).toBe('')
    expect(parsed.agenda[0]?.sourceKind).toBe('other')
  })

  it('caps the list at 24 events and 40 tasks', () => {
    const events = Array.from({ length: 30 }, (_, i) =>
      `{"k":"agenda","title":"Event ${i}","start":"2026-11-21T15:00:00.000Z","end":"2026-11-21T16:00:00.000Z","allDay":false,"calendar":"Local","sourceKind":"local","location":""}`
    )
    const tasks = Array.from({ length: 50 }, (_, i) =>
      `{"k":"task","title":"Task ${i}","due":"","list":"Tasks","sourceKind":"local"}`
    )
    const parsed = parseLocalPimStdout(
      ['{"k":"status","v":"ok"}', '{"k":"access","side":"agenda","v":"full"}', ...events, ...tasks, '{"k":"end"}'].join(
        '\n'
      )
    )
    expect(parsed.agenda).toHaveLength(24)
    expect(parsed.tasks).toHaveLength(40)
  })

  it('rejects a payload that is not the line protocol', () => {
    expect(parseLocalPimStdout('not json').ok).toBe(false)
    expect(parseLocalPimStdout('').ok).toBe(false)
  })
})
