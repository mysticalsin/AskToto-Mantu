import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const execCalls = vi.hoisted(() => [] as { file: string; args: string[] }[])
const execPlan = vi.hoisted(() => ({ fail: 0, stdout: null as string | null }))
vi.mock('../../infra/process/exec-file', () => ({
  execFileNoShellOutput: (
    file: string,
    args: readonly string[],
    _options: unknown,
    callback: (error: Error | null, stdout: string, stderr: string) => void
  ) => {
    execCalls.push({ file, args: [...args] })
    if (execPlan.fail > 0) {
      execPlan.fail -= 1
      callback(Object.assign(new Error('helper failed'), { code: 1 }), '', '')
      return
    }
    callback(null, execPlan.stdout ?? '{"ok":true,"found":false}', '')
  }
}))

import { bindMeetingUiRuntimeForTests } from './meeting-ui-gate'
import {
  meetingUiScriptCandidates,
  meetingUiSpawn,
  readPlatformMeetingUi,
  readWithTimeout,
  snapshotFromHelperStdout
} from './platform-reader'

const temps: string[] = []
const granted = {
  platform: 'darwin' as const,
  accessibilityTrusted: () => true,
  automationStatus: async () => 'granted' as const
}

function resourcesWith(name: string): string {
  const root = mkdtempSync(join(tmpdir(), 'meeting-ui-res-'))
  temps.push(root)
  mkdirSync(join(root, 'speaker-names'), { recursive: true })
  writeFileSync(join(root, 'speaker-names', name), '// fixture\n')
  return root
}

function repoWith(name: string): string {
  const root = mkdtempSync(join(tmpdir(), 'meeting-ui-repo-'))
  temps.push(root)
  const dir = join(root, 'resources', 'speaker-names')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, name), '// fixture\n')
  return root
}

beforeEach(() => {
  execCalls.length = 0
  execPlan.fail = 0
  execPlan.stdout = null
  bindMeetingUiRuntimeForTests({ packaged: true, osProbe: { platform: 'darwin' } })
})

afterEach(() => {
  bindMeetingUiRuntimeForTests({ packaged: true, osProbe: { platform: 'darwin' } })
  while (temps.length) rmSync(temps.pop() as string, { recursive: true, force: true })
})

describe('meeting UI reader', () => {
  it('parses a helper snapshot and drops malformed, refused, and huge output', () => {
    expect(snapshotFromHelperStdout('', 1)).toBeNull()
    expect(snapshotFromHelperStdout('not json', 1)).toBeNull()
    expect(snapshotFromHelperStdout('{"ok":false,"reason":"unavailable"}', 1)).toBeNull()
    expect(snapshotFromHelperStdout('{"ok":true,"found":false}', 1)).toBeNull()
    expect(snapshotFromHelperStdout('{"ok":true,"found":true}', 1)).toBeNull()
    expect(snapshotFromHelperStdout('null', 1)).toBeNull()
    expect(snapshotFromHelperStdout('[]', 1)).toBeNull()
    const snap = snapshotFromHelperStdout(
      '{"ok":true,"found":true,"app":"zoom","title":"Zoom Meeting","nodes":[{"name":"Mina Cho"}]}',
      10
    )
    expect(snap).toMatchObject({ atMs: 10, appHint: 'zoom', title: 'Zoom Meeting' })
    expect(snap?.nodes?.[0]).toMatchObject({ name: 'Mina Cho' })
    const longTitle = 'T'.repeat(250)
    const sliced = snapshotFromHelperStdout(
      `{"ok":true,"found":true,"title":"${longTitle}","nodes":[]}`,
      3
    )
    expect(sliced?.title?.length).toBe(200)
    expect(snapshotFromHelperStdout('{"nodes":[]}'.padEnd(500_001, ' '), 1)).toBeNull()
  })

  it('spawns a fixed binary with the script path and never a bare powershell name', () => {
    expect(meetingUiSpawn('darwin', '/tmp/meeting-ui.js')).toEqual({
      file: '/usr/bin/osascript',
      args: ['-l', 'JavaScript', '/tmp/meeting-ui.js']
    })
    const win = meetingUiSpawn('win32', 'C:/speaker-names/meeting-ui.ps1')
    expect(win?.file).not.toBe('powershell.exe')
    expect(win?.file.endsWith('powershell.exe')).toBe(true)
    expect(win?.args).toEqual([
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      'C:/speaker-names/meeting-ui.ps1'
    ])
    expect(meetingUiSpawn('linux', '/tmp/meeting-ui.js')).toBeNull()
  })

  it('uses the resources path, and the dev checkout only when the app is not packaged', () => {
    expect(
      meetingUiScriptCandidates({
        platform: 'darwin',
        resourcesPath: '/Apps/Resources',
        cwd: '/repo',
        packaged: false
      })
    ).toEqual(['/Apps/Resources/speaker-names/meeting-ui.js', '/repo/resources/speaker-names/meeting-ui.js'])
    expect(
      meetingUiScriptCandidates({
        platform: 'darwin',
        resourcesPath: '/Apps/Resources',
        cwd: '/repo',
        packaged: true
      })
    ).toEqual(['/Apps/Resources/speaker-names/meeting-ui.js'])
    expect(
      meetingUiScriptCandidates({ platform: 'win32', resourcesPath: '', cwd: '/repo', packaged: false })
    ).toEqual(['/repo/resources/speaker-names/meeting-ui.ps1'])
    expect(meetingUiScriptCandidates({ platform: 'linux', resourcesPath: '/x', cwd: '/y', packaged: false })).toEqual(
      []
    )
  })

  it('times out a reader that never returns', async () => {
    const hung = new Promise<string>(() => undefined)
    await expect(readWithTimeout(hung, 20)).resolves.toBeNull()
  })

  it('returns null when no script exists, without throwing', async () => {
    await expect(
      readPlatformMeetingUi({
        platform: 'darwin',
        resourcesPath: '/no/such/resources',
        cwd: '/no/such/repo',
        packaged: true,
        osProbe: granted,
        now: () => 1
      })
    ).resolves.toBeNull()
    expect(execCalls).toEqual([])
  })

  it('does not spawn osascript on darwin unless Accessibility and System Events are granted', async () => {
    const resources = resourcesWith('meeting-ui.js')
    const cwd = repoWith('meeting-ui.js')
    const cases = [
      {
        platform: 'darwin' as const,
        accessibilityTrusted: () => false,
        automationStatus: async () => 'granted' as const
      },
      {
        platform: 'darwin' as const,
        accessibilityTrusted: () => true,
        automationStatus: async () => 'unknown' as const
      },
      {
        platform: 'darwin' as const,
        accessibilityTrusted: () => true,
        automationStatus: async () => 'denied' as const
      },
      { platform: 'darwin' as const },
      {
        platform: 'darwin' as const,
        accessibilityTrusted: () => true,
        automationStatus: async () => {
          throw new Error('helper crashed')
        }
      }
    ]
    for (const osProbe of cases) {
      execCalls.length = 0
      await expect(
        readPlatformMeetingUi({
          platform: 'darwin',
          resourcesPath: resources,
          cwd,
          packaged: false,
          osProbe,
          now: () => 1
        })
      ).resolves.toBeNull()
      expect(execCalls).toEqual([])
    }
  })

  it('spawns osascript only for the resources script when the grant is already held', async () => {
    const resources = resourcesWith('meeting-ui.js')
    const cwd = repoWith('meeting-ui.js')
    const automationStatus = vi.fn(async () => 'granted' as const)
    await readPlatformMeetingUi({
      platform: 'darwin',
      resourcesPath: resources,
      cwd,
      packaged: true,
      osProbe: { platform: 'darwin', accessibilityTrusted: () => true, automationStatus },
      now: () => 4
    })
    expect(automationStatus).toHaveBeenCalledWith('com.apple.systemevents')
    expect(execCalls).toHaveLength(1)
    expect(execCalls[0]?.file).toBe('/usr/bin/osascript')
    expect(execCalls[0]?.args).toEqual([
      '-l',
      'JavaScript',
      join(resources, 'speaker-names', 'meeting-ui.js')
    ])
  })

  it('never runs a script planted in the working directory of a packaged app', async () => {
    const cwd = repoWith('meeting-ui.js')
    await readPlatformMeetingUi({
      platform: 'darwin',
      resourcesPath: '/no/such/resources',
      cwd,
      packaged: true,
      osProbe: granted,
      now: () => 1
    })
    expect(execCalls).toEqual([])
  })

  it('stops after the first helper answers, on macOS and Windows', async () => {
    for (const platform of ['darwin', 'win32'] as const) {
      const name = platform === 'darwin' ? 'meeting-ui.js' : 'meeting-ui.ps1'
      const resources = resourcesWith(name)
      const cwd = repoWith(name)
      execCalls.length = 0
      await readPlatformMeetingUi({
        platform,
        resourcesPath: resources,
        cwd,
        packaged: false,
        osProbe: granted,
        now: () => 1
      })
      expect(execCalls).toHaveLength(1)
      expect(execCalls[0]?.args.at(-1)).toBe(join(resources, 'speaker-names', name))
    }
  })

  it('does not try the dev script when the resources script prints junk', async () => {
    const resources = resourcesWith('meeting-ui.js')
    const cwd = repoWith('meeting-ui.js')
    execPlan.stdout = 'not-json'
    await readPlatformMeetingUi({
      platform: 'darwin',
      resourcesPath: resources,
      cwd,
      packaged: false,
      osProbe: granted,
      now: () => 1
    })
    expect(execCalls).toHaveLength(1)
    expect(execCalls[0]?.args.at(-1)).toBe(join(resources, 'speaker-names', 'meeting-ui.js'))
  })

  it('tries the dev script when the resources script fails to answer', async () => {
    const resources = resourcesWith('meeting-ui.js')
    const cwd = repoWith('meeting-ui.js')
    execPlan.fail = 1
    await readPlatformMeetingUi({
      platform: 'darwin',
      resourcesPath: resources,
      cwd,
      packaged: false,
      osProbe: granted,
      now: () => 1
    })
    expect(execCalls).toHaveLength(2)
    expect(execCalls[0]?.args.at(-1)).toBe(join(resources, 'speaker-names', 'meeting-ui.js'))
    expect(execCalls[1]?.args.at(-1)).toBe(join(cwd, 'resources', 'speaker-names', 'meeting-ui.js'))
  })

  it('uses the dev script only when unpackaged and the resources script is absent', async () => {
    const cwd = repoWith('meeting-ui.js')
    await readPlatformMeetingUi({
      platform: 'darwin',
      resourcesPath: '/no/such/resources',
      cwd,
      packaged: false,
      osProbe: granted,
      now: () => 1
    })
    expect(execCalls).toHaveLength(1)
    expect(execCalls[0]?.args.at(-1)).toBe(join(cwd, 'resources', 'speaker-names', 'meeting-ui.js'))
  })

  it('on Windows does not consult the macOS grant and still will not use a packaged cwd script', async () => {
    const resources = resourcesWith('meeting-ui.ps1')
    const cwd = repoWith('meeting-ui.ps1')
    await readPlatformMeetingUi({
      platform: 'win32',
      resourcesPath: resources,
      cwd,
      packaged: true,
      osProbe: {
        platform: 'win32',
        accessibilityTrusted: () => false,
        automationStatus: async () => 'denied'
      },
      now: () => 1
    })
    expect(execCalls).toHaveLength(1)
    expect(execCalls[0]?.file.endsWith('powershell.exe')).toBe(true)
    expect(execCalls[0]?.args.at(-1)).toBe(join(resources, 'speaker-names', 'meeting-ui.ps1'))

    execCalls.length = 0
    await readPlatformMeetingUi({
      platform: 'win32',
      resourcesPath: '/no/such/resources',
      cwd,
      packaged: true,
      osProbe: { platform: 'win32' },
      now: () => 1
    })
    expect(execCalls).toEqual([])
  })

  it('uses a granted runtime pin when the caller does not pass a probe', async () => {
    const resources = resourcesWith('meeting-ui.js')
    const automationStatus = vi.fn(async () => 'granted' as const)
    bindMeetingUiRuntimeForTests({
      packaged: true,
      osProbe: { platform: 'darwin', accessibilityTrusted: () => true, automationStatus }
    })
    await readPlatformMeetingUi({ platform: 'darwin', resourcesPath: resources, cwd: '/planted', now: () => 1 })
    await readPlatformMeetingUi({ platform: 'darwin', resourcesPath: resources, cwd: '/planted', now: () => 2 })
    expect(automationStatus).toHaveBeenCalledTimes(2)
    expect(execCalls).toHaveLength(2)
    expect(execCalls[0]?.file).toBe('/usr/bin/osascript')
    expect(execCalls[0]?.args.at(-1)).toBe(join(resources, 'speaker-names', 'meeting-ui.js'))
    expect(execCalls[1]?.args.at(-1)).toBe(join(resources, 'speaker-names', 'meeting-ui.js'))
  })

  it('rechecks the probe on every read and does not spawn after the grant is gone', async () => {
    const resources = resourcesWith('meeting-ui.js')
    const automationStatus = vi.fn(async (): Promise<'granted' | 'unknown'> => 'unknown')
    bindMeetingUiRuntimeForTests({
      packaged: true,
      osProbe: { platform: 'darwin', accessibilityTrusted: () => true, automationStatus }
    })
    await readPlatformMeetingUi({ platform: 'darwin', resourcesPath: resources, now: () => 1 })
    await readPlatformMeetingUi({ platform: 'darwin', resourcesPath: resources, now: () => 2 })
    expect(automationStatus).toHaveBeenCalledTimes(2)
    expect(execCalls).toEqual([])

    automationStatus.mockResolvedValue('granted')
    await readPlatformMeetingUi({ platform: 'darwin', resourcesPath: resources, now: () => 3 })
    expect(execCalls).toHaveLength(1)
    automationStatus.mockResolvedValue('unknown')
    await readPlatformMeetingUi({ platform: 'darwin', resourcesPath: resources, now: () => 4 })
    expect(automationStatus).toHaveBeenCalledTimes(4)
    expect(execCalls).toHaveLength(1)
  })

  it('returns null on linux without spawning', async () => {
    await expect(
      readPlatformMeetingUi({ platform: 'linux', packaged: true, osProbe: granted, now: () => 1 })
    ).resolves.toBeNull()
    expect(execCalls).toEqual([])
  })
})
