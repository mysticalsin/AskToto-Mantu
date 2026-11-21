import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { LocalPimExec, LocalPimExecResult } from './read'
import { readLocalPim, requestLocalPimAccess } from './read'

const fixture = (name: string): string =>
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', name), 'utf8')

const NOW = new Date('2026-11-21T12:00:00.000Z')
const START = String(Math.floor(NOW.getTime() / 1000) - 3600)
const END = String(Math.floor(NOW.getTime() / 1000) + 36 * 3600)

function identify(args: readonly string[]): string {
  const blob = args.join('\n')
  if (blob.includes('REQUEST-EVENTKIT')) return 'request'
  if (blob.includes('READ-EVENTKIT')) return 'eventkit'
  if (blob.includes('PROBE-OUTLOOK-MAC')) return 'probe-mac'
  if (blob.includes('READ-OUTLOOK-MAC')) return 'outlook-mac'
  if (blob.includes('PROBE-OUTLOOK-WIN')) return 'probe-win'
  if (blob.includes('READ-OUTLOOK-WIN')) return 'outlook-win'
  return 'unknown'
}

function harness(replies: Record<string, Partial<LocalPimExecResult>>, reject = false) {
  const calls: { file: string; args: readonly string[]; timeoutMs: number; id: string }[] = []
  const exec: LocalPimExec = async (command) => {
    const id = identify(command.args)
    calls.push({ file: command.file, args: command.args, timeoutMs: command.timeoutMs, id })
    if (reject) throw new Error('boom')
    const reply = replies[id] ?? { ok: false, stdout: '', stderr: '', timedOut: false }
    return {
      ok: reply.ok ?? true,
      stdout: reply.stdout ?? '',
      stderr: reply.stderr ?? '',
      timedOut: reply.timedOut ?? false
    }
  }
  return { exec, calls }
}

const text = (value: unknown): string => JSON.stringify(value)

describe('readLocalPim', () => {
  it('does not start a process while the toggle is off', async () => {
    const { exec, calls } = harness({})
    const snapshot = await readLocalPim({ enabled: false, platform: 'darwin', exec, now: NOW })
    expect(calls).toEqual([])
    expect(snapshot.state).toBe('off')
    expect(snapshot.agenda).toEqual([])
    expect(snapshot.tasks).toEqual([])
    expect(text(snapshot)).not.toContain('Design review')
  })

  it('does not start a process on a system with no supported route', async () => {
    const { exec, calls } = harness({})
    const snapshot = await readLocalPim({ enabled: true, platform: 'linux', exec, now: NOW })
    expect(calls).toEqual([])
    expect(snapshot.state).toBe('unsupported')
  })

  it('reads EventKit through osascript and keeps the synthetic agenda', async () => {
    const { exec, calls } = harness({
      'probe-mac': { stdout: fixture('probe-missing.txt') },
      eventkit: { stdout: fixture('eventkit-ready.txt') }
    })
    const snapshot = await readLocalPim({ enabled: true, platform: 'darwin', exec, now: NOW })
    expect(snapshot.state).toBe('ready')
    expect(snapshot.agenda.map((item) => item.title)).toEqual(['Design review'])
    expect(snapshot.agenda[0]?.via).toBe('eventkit')
    expect(snapshot.tasks.map((item) => item.title)).toEqual(['Send the notes'])
    expect(snapshot.message).not.toContain('Design review')
    const read = calls.find((call) => call.id === 'eventkit')
    expect(read?.file).toBe('/usr/bin/osascript')
    expect(read?.args).toEqual(expect.arrayContaining(['metis-pim-argv', START, END]))
    expect(read?.args.join('\n')).not.toContain('Design review')
    expect(read?.timeoutMs).toBeLessThanOrEqual(10_000)
    expect(calls.some((call) => call.id === 'outlook-mac')).toBe(false)
  })

  it('returns the empty state when the stores are readable and have nothing in the window', async () => {
    const { exec } = harness({
      'probe-mac': { stdout: fixture('probe-missing.txt') },
      eventkit: { stdout: fixture('eventkit-empty.txt') }
    })
    const snapshot = await readLocalPim({ enabled: true, platform: 'darwin', exec, now: NOW })
    expect(snapshot.state).toBe('empty')
    expect(snapshot.agenda).toEqual([])
    expect(snapshot.tasks).toEqual([])
  })

  it('reports a Calendar or Reminders refusal and drops any titles in that payload', async () => {
    const { exec, calls } = harness({
      'probe-mac': { stdout: fixture('probe-missing.txt') },
      eventkit: { stdout: fixture('eventkit-denied.txt') }
    })
    const snapshot = await readLocalPim({ enabled: true, platform: 'darwin', exec, now: NOW })
    expect(snapshot.state).toBe('permission-denied')
    expect(snapshot.taskAccess).toBe('not-determined')
    expect(text(snapshot)).not.toContain('Hidden meeting')
    expect(calls.some((call) => call.id === 'request')).toBe(false)
  })

  it('maps an Automation refusal on stderr to permission-denied without keeping stderr', async () => {
    const { exec } = harness({
      'probe-mac': { stdout: fixture('probe-missing.txt') },
      eventkit: { ok: false, stdout: '', stderr: 'not authorized to send Apple events (-1743) SENTINEL-TITLE' }
    })
    const snapshot = await readLocalPim({ enabled: true, platform: 'darwin', exec, now: NOW })
    expect(snapshot.state).toBe('permission-denied')
    expect(text(snapshot)).not.toContain('SENTINEL-TITLE')
  })

  it('discards a partial stdout when the read times out', async () => {
    const { exec } = harness({
      'probe-mac': { stdout: fixture('probe-missing.txt') },
      eventkit: { ok: false, timedOut: true, stdout: '{"k":"agenda","title":"LEAKED-PARTIAL"}' }
    })
    const snapshot = await readLocalPim({ enabled: true, platform: 'darwin', exec, now: NOW })
    expect(snapshot.state).toBe('timeout')
    expect(text(snapshot)).not.toContain('LEAKED-PARTIAL')
  })

  it('still reads classic Outlook on the Mac when it is installed, and dedupes the shared event', async () => {
    const { exec, calls } = harness({
      'probe-mac': { stdout: fixture('probe-installed.txt') },
      eventkit: { stdout: fixture('eventkit-ready.txt') },
      'outlook-mac': { stdout: fixture('outlook-mac-ready.txt') }
    })
    const snapshot = await readLocalPim({ enabled: true, platform: 'darwin', exec, now: NOW })
    expect(calls.map((call) => call.id)).toEqual(['probe-mac', 'eventkit', 'outlook-mac'])
    expect(snapshot.agenda).toHaveLength(1)
    expect(snapshot.agenda[0]?.via).toBe('eventkit')
    expect(snapshot.tasks.map((item) => item.title).sort()).toEqual(['Book the room', 'Send the notes'])
  })

  it('keeps going when the Outlook probe is garbage', async () => {
    const { exec, calls } = harness({
      'probe-mac': { stdout: 'NOT JSON' },
      eventkit: { stdout: fixture('eventkit-ready.txt') }
    })
    const snapshot = await readLocalPim({ enabled: true, platform: 'darwin', exec, now: NOW })
    expect(snapshot.state).toBe('ready')
    expect(calls.some((call) => call.id === 'outlook-mac')).toBe(false)
  })

  it('uses classic Outlook COM on Windows and does not launch Outlook', async () => {
    const { exec, calls } = harness({
      'probe-win': { stdout: fixture('probe-classic.txt') },
      'outlook-win': { stdout: fixture('outlook-win-ready.txt') }
    })
    const snapshot = await readLocalPim({
      enabled: true,
      platform: 'win32',
      exec,
      now: NOW,
      systemRoot: 'C:\\Windows'
    })
    expect(snapshot.state).toBe('ready')
    expect(snapshot.agenda[0]?.title).toBe('Budget check')
    expect(snapshot.agenda[0]?.via).toBe('outlook-win')
    const read = calls.find((call) => call.id === 'outlook-win')
    expect(read?.file.replace(/\\/g, '/')).toMatch(/WindowsPowerShell\/v1\.0\/powershell\.exe$/)
    expect(read?.args).toEqual(expect.arrayContaining(['-NoProfile', '-NonInteractive', '-Command']))
    expect(read?.args.join('\n')).not.toContain('Bypass')
    expect(read?.args.join('\n')).not.toContain('Budget check')
  })

  it('says when classic Outlook is installed but not running', async () => {
    const { exec } = harness({
      'probe-win': { stdout: fixture('probe-classic.txt') },
      'outlook-win': { stdout: fixture('outlook-win-not-running.txt') }
    })
    const snapshot = await readLocalPim({ enabled: true, platform: 'win32', exec, now: NOW })
    expect(snapshot.state).toBe('app-not-running')
  })

  it('does not call COM when only the new Outlook is installed', async () => {
    const { exec, calls } = harness({ 'probe-win': { stdout: fixture('probe-new-outlook.txt') } })
    const snapshot = await readLocalPim({ enabled: true, platform: 'win32', exec, now: NOW })
    expect(snapshot.state).toBe('new-outlook')
    expect(calls.map((call) => call.id)).toEqual(['probe-win'])
  })

  it('reports a missing Outlook on Windows', async () => {
    const { exec, calls } = harness({ 'probe-win': { stdout: fixture('probe-app-missing.txt') } })
    const snapshot = await readLocalPim({ enabled: true, platform: 'win32', exec, now: NOW })
    expect(snapshot.state).toBe('app-missing')
    expect(calls.some((call) => call.id === 'outlook-win')).toBe(false)
  })

  it('passes the marker into classic Outlook and parses the AppleScript get result', async () => {
    const shaped = [
      '{1, {"Design, review"}, {date "Saturday, November 21, 2026 at 3:00:00 PM"},',
      '{date "Saturday, November 21, 2026 at 3:30:00 PM"}, {"Room 4"}, 1, {"Send the notes"},',
      '{date "Saturday, November 21, 2026 at 6:00:00 PM"}, {false}}'
    ].join(' ')
    const { exec, calls } = harness({
      'probe-mac': { stdout: fixture('probe-installed.txt') },
      eventkit: { stdout: fixture('eventkit-empty.txt') },
      'outlook-mac': { stdout: shaped }
    })
    const snapshot = await readLocalPim({ enabled: true, platform: 'darwin', exec, now: NOW })
    const outlook = calls.find((call) => call.id === 'outlook-mac')
    expect(outlook?.args).toContain('metis-pim-argv')
    expect(snapshot.agenda.map((item) => item.title)).toEqual(['Design, review'])
    expect(snapshot.agenda[0]?.location).toBe('Room 4')
    expect(snapshot.agenda[0]?.via).toBe('outlook-mac')
    expect(snapshot.agenda[0]?.start).toMatch(/^2026-11-21T/)
    expect(snapshot.tasks.map((item) => item.title)).toEqual(['Send the notes'])
    expect(snapshot.state).toBe('ready')
  })

  it('turns a thrown runner into an error snapshot', async () => {
    const { exec } = harness({}, true)
    const snapshot = await readLocalPim({ enabled: true, platform: 'darwin', exec, now: NOW })
    expect(snapshot.state).toBe('error')
    expect(text(snapshot)).not.toContain('boom')
  })
})

describe('requestLocalPimAccess', () => {
  it('does not prompt while the toggle is off, even after an explicit confirmation', async () => {
    const { exec, calls } = harness({})
    const access = await requestLocalPimAccess({ platform: 'darwin', exec, confirmed: true, enabled: false })
    expect(calls).toEqual([])
    expect(access).toEqual({ agenda: 'denied', tasks: 'denied' })
  })

  it('does not prompt unless the person confirmed, and never prompts off the Mac', async () => {
    const quiet = harness({})
    await requestLocalPimAccess({ platform: 'darwin', exec: quiet.exec, confirmed: false, enabled: true })
    expect(quiet.calls).toEqual([])
    const windows = harness({})
    await requestLocalPimAccess({ platform: 'win32', exec: windows.exec, confirmed: true, enabled: true })
    expect(windows.calls).toEqual([])
  })

  it('runs only the request script after an explicit confirmation', async () => {
    const { exec, calls } = harness({
      request: { stdout: '{"k":"status","v":"ok"}\n{"k":"access","side":"agenda","v":"full"}\n{"k":"access","side":"tasks","v":"denied"}\n{"k":"end"}' }
    })
    const access = await requestLocalPimAccess({ platform: 'darwin', exec, confirmed: true, enabled: true })
    expect(calls.map((call) => call.id)).toEqual(['request'])
    expect(calls[0]?.file).toBe('/usr/bin/osascript')
    expect(access).toEqual({ agenda: 'full', tasks: 'denied' })
  })
})
