import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  MAC_EVENTKIT_READ_SCRIPT,
  MAC_EVENTKIT_REQUEST_SCRIPT,
  MAC_OUTLOOK_PROBE_SCRIPT,
  MAC_OUTLOOK_READ_SCRIPT,
  WIN_OUTLOOK_PROBE_SCRIPT,
  WIN_OUTLOOK_READ_SCRIPT
} from './scripts'

const dir = dirname(fileURLToPath(import.meta.url))
const source = (name: string): string => readFileSync(join(dir, name), 'utf8')
const production = readdirSync(dir)
  .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
  .map((name) => source(name))
  .join('\n')

const forbidden = [
  'tccutil',
  'TCC.db',
  'Group Containers',
  'Keychain',
  'Credential Manager',
  'graph.microsoft',
  'login.microsoftonline',
  'todosqlite',
  'userdatabase.db',
  '.olk',
  'CreateItem',
  'make new'
]

describe('local PIM scripts stay on the supported read-only interfaces', () => {
  it('does not mention a database, a token store, or a write', () => {
    expect(production).not.toMatch(/\bdo\s+shell\s+script\b/i)
    expect(production).not.toMatch(/\brun\s+script\b/i)
    expect(production).not.toMatch(/\binvoke-expression\b/i)
    for (const phrase of forbidden) expect(production, phrase).not.toContain(phrase)
    expect(production).not.toContain('.Save')
    expect(production).not.toContain('.Delete')
    expect(production).not.toContain('shell: true')
  })

  it('reads EventKit without asking for access, and asks only from the request script', () => {
    expect(MAC_EVENTKIT_READ_SCRIPT).toContain('READ-EVENTKIT')
    expect(MAC_EVENTKIT_READ_SCRIPT).toContain('authorizationStatusForEntityType')
    expect(MAC_EVENTKIT_READ_SCRIPT).toContain('predicateForEventsWithStartDateEndDateCalendars')
    expect(MAC_EVENTKIT_READ_SCRIPT).toContain('fetchRemindersMatchingPredicateCompletion')
    expect(MAC_EVENTKIT_READ_SCRIPT).not.toContain('requestFullAccess')
    expect(MAC_EVENTKIT_READ_SCRIPT).not.toContain('requestAccessToEntityType')
    expect(MAC_EVENTKIT_REQUEST_SCRIPT).toContain('REQUEST-EVENTKIT')
    expect(MAC_EVENTKIT_REQUEST_SCRIPT).toContain('requestFullAccessToEventsWithCompletion')
    expect(MAC_EVENTKIT_REQUEST_SCRIPT).toContain('requestFullAccessToRemindersWithCompletion')
    expect(MAC_EVENTKIT_REQUEST_SCRIPT).not.toContain('predicateForEvents')
    expect(MAC_EVENTKIT_REQUEST_SCRIPT).not.toContain('fetchReminders')
  })

  it('checks that classic Outlook is already running before talking to it', () => {
    expect(MAC_OUTLOOK_PROBE_SCRIPT).toContain('PROBE-OUTLOOK-MAC')
    expect(MAC_OUTLOOK_PROBE_SCRIPT).not.toContain('tell application "Microsoft Outlook"')
    const running = MAC_OUTLOOK_READ_SCRIPT.indexOf('application "Microsoft Outlook" is running')
    const tell = MAC_OUTLOOK_READ_SCRIPT.indexOf('tell application "Microsoft Outlook"')
    expect(running).toBeGreaterThan(-1)
    expect(tell).toBeGreaterThan(running)
    expect(MAC_OUTLOOK_READ_SCRIPT).not.toContain('System Events')
    expect(MAC_OUTLOOK_READ_SCRIPT).toContain('calendar event')
    expect(MAC_OUTLOOK_READ_SCRIPT).toContain('every task')
  })

  it('attaches to a running classic Outlook and reads the Calendar and Tasks folders', () => {
    expect(WIN_OUTLOOK_PROBE_SCRIPT).toContain('PROBE-OUTLOOK-WIN')
    expect(WIN_OUTLOOK_PROBE_SCRIPT).toContain('Microsoft.OutlookForWindows')
    expect(WIN_OUTLOOK_READ_SCRIPT).toContain('READ-OUTLOOK-WIN')
    expect(WIN_OUTLOOK_READ_SCRIPT).toContain('GetActiveObject')
    expect(WIN_OUTLOOK_READ_SCRIPT).not.toContain('New-Object -ComObject')
    expect(WIN_OUTLOOK_READ_SCRIPT).toContain('GetDefaultFolder(9)')
    expect(WIN_OUTLOOK_READ_SCRIPT).toContain('GetDefaultFolder(13)')
    expect(WIN_OUTLOOK_READ_SCRIPT).not.toContain('.Body')
  })

  it('starts the real process with execFile and shell false', () => {
    const runner = source('exec.ts')
    expect(runner).toMatch(/import \{ execFile \} from 'node:child_process'/)
    expect(runner).toContain('shell: false')
    expect(runner).not.toMatch(/\bspawn\b/)
    expect(runner).not.toContain('shell: true')
  })

  it('keeps every production file under 800 lines', () => {
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.ts') || name.endsWith('.test.ts')) continue
      const lines = source(name).split('\n').length
      expect(lines, name).toBeLessThanOrEqual(800)
    }
  })
})
