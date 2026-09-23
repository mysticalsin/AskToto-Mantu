import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { execFileMock, spawnMock } = vi.hoisted(() => ({
  execFileMock: vi.fn(),
  spawnMock: vi.fn()
}))

vi.mock('node:child_process', () => {
  const execFile = (...args: unknown[]) => execFileMock(...args)
  Object.defineProperty(execFile, Symbol.for('nodejs.util.promisify.custom'), {
    value: (...args: unknown[]) => execFileMock(...args)
  })
  return { execFile, spawn: spawnMock }
})
vi.mock('./mac-helper', () => ({ macHelperPath: () => '/bundle/metis-mac-helper' }))

import { executeDesktopAction } from './desktop-adapters'

beforeEach(() => vi.resetAllMocks())

type SpawnedGui = EventEmitter & { unref: ReturnType<typeof vi.fn>; kill: ReturnType<typeof vi.fn> }

function persistentGui(): SpawnedGui {
  const child = new EventEmitter() as SpawnedGui
  child.unref = vi.fn()
  child.kill = vi.fn()
  return child
}

describe('desktop adapters fixed-demo request guard', () => {
  it.each([
    ['darwin' as const, { id: 'desktop.create_note' as const, args: { title: '"; do shell script "bad"' } }],
    ['win32' as const, { id: 'desktop.google_search' as const, args: { q: 'https://attacker.invalid/?x=1' } }]
  ])('rejects an unsupported request before any %s process call', async (platform, request) => {
    const result = await executeDesktopAction(request, platform)

    expect(result.ok).toBe(false)
    expect(result.outcome).toBe('unsupported')
    expect(execFileMock).not.toHaveBeenCalled()
    expect(spawnMock).not.toHaveBeenCalled()
  })

  it('acknowledges a fixed Notepad launch after process creation without waiting for exit', async () => {
    const child = persistentGui()
    spawnMock.mockReturnValueOnce(child)

    const resultPromise = executeDesktopAction(
      { id: 'desktop.create_note', args: { title: 'hello' } },
      'win32'
    )
    await Promise.resolve()

    expect(spawnMock).toHaveBeenCalledWith('C:\\Windows\\notepad.exe', [], {
      detached: false,
      shell: false,
      stdio: 'ignore',
      windowsHide: true
    })
    expect(child.kill).not.toHaveBeenCalled()

    child.emit('spawn')

    await expect(resultPromise).resolves.toMatchObject({
      id: 'desktop.create_note',
      ok: true,
      outcome: 'unknown'
    })
    expect(child.unref).toHaveBeenCalledOnce()
    expect(child.kill).not.toHaveBeenCalled()
  })

  it('returns a visible failure when fixed Notepad process creation fails', async () => {
    const child = persistentGui()
    spawnMock.mockReturnValueOnce(child)

    const resultPromise = executeDesktopAction(
      { id: 'desktop.create_note', args: { title: 'hello' } },
      'win32'
    )
    child.emit('error', new Error('access denied'))

    await expect(resultPromise).resolves.toMatchObject({
      id: 'desktop.create_note',
      ok: false,
      outcome: 'failed',
      detail: 'access denied'
    })
    expect(child.kill).not.toHaveBeenCalled()
  })
})

describe('desktop.open_notes observed outcome', () => {
  it('verifies Apple Notes only when the bundled helper observes its exact frontmost bundle', async () => {
    execFileMock
      .mockResolvedValueOnce({ stdout: '', stderr: '' })
      .mockResolvedValueOnce({ stdout: 'com.apple.Notes\t472\tNotes\n', stderr: '' })

    const result = await executeDesktopAction({ id: 'desktop.open_notes', args: {} }, 'darwin')

    expect(result).toMatchObject({ id: 'desktop.open_notes', ok: true, outcome: 'verified' })
    expect(execFileMock.mock.calls[0]?.slice(0, 2)).toEqual([
      '/usr/bin/open',
      ['-a', '/System/Applications/Notes.app']
    ])
    expect(execFileMock.mock.calls[1]?.slice(0, 2)).toEqual([
      '/bundle/metis-mac-helper',
      ['wait-frontmost', 'com.apple.Notes', '/System/Applications/Notes.app', '2500']
    ])
  })

  it('does not claim Apple Notes success when another app is observed', async () => {
    execFileMock
      .mockResolvedValueOnce({ stdout: '', stderr: '' })
      .mockResolvedValueOnce({ stdout: 'com.apple.finder\t472\tFinder\n', stderr: '' })

    await expect(executeDesktopAction({ id: 'desktop.open_notes', args: {} }, 'darwin')).resolves.toMatchObject({
      id: 'desktop.open_notes',
      ok: true,
      outcome: 'unknown'
    })
  })

  it('verifies Windows Notepad only when a trusted GUI process is observed', async () => {
    const child = persistentGui()
    spawnMock.mockReturnValueOnce(child)
    execFileMock.mockResolvedValueOnce({
      stdout: '2488\tC:\\Program Files\\WindowsApps\\Microsoft.WindowsNotepad_11.2504.8.0_x64__8wekyb3d8bbwe\\Notepad\\Notepad.exe\n',
      stderr: ''
    })

    const pending = executeDesktopAction({ id: 'desktop.open_notes', args: {} }, 'win32')
    child.emit('spawn')
    const result = await pending

    expect(result).toMatchObject({ id: 'desktop.open_notes', ok: true, outcome: 'verified' })
    expect(spawnMock).toHaveBeenCalledOnce()
    expect(spawnMock.mock.calls[0]?.[0]).toBe('C:\\Windows\\notepad.exe')
    expect(String(execFileMock.mock.calls[0]?.[0]).replaceAll('/', '\\')).toBe(
      'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
    )
  })

  it('does not verify an untrusted lookalike notepad process', async () => {
    const child = persistentGui()
    spawnMock.mockReturnValueOnce(child)
    execFileMock.mockResolvedValueOnce({ stdout: '2488\tC:\\Users\\ExampleUser\\notepad.exe\n', stderr: '' })

    const pending = executeDesktopAction({ id: 'desktop.open_notes', args: {} }, 'win32')
    child.emit('spawn')

    await expect(pending).resolves.toMatchObject({ id: 'desktop.open_notes', ok: true, outcome: 'unknown' })
  })

  it('does not verify Windows Notepad without an observed GUI window', async () => {
    const child = persistentGui()
    spawnMock.mockReturnValueOnce(child)
    execFileMock.mockResolvedValueOnce({ stdout: '', stderr: '' })

    const pending = executeDesktopAction({ id: 'desktop.open_notes', args: {} }, 'win32')
    child.emit('spawn')

    await expect(pending).resolves.toMatchObject({ id: 'desktop.open_notes', ok: true, outcome: 'unknown' })
  })
})
