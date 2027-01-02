import type { SpawnOptions } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// foreground-watcher.ts imports mac-helper.ts (electron + logger chain) for the darwin spawn spec — mock
// it so these tests are hermetic AND deterministic: on a dev mac the real helper binary exists at
// resources/mac-helper and an unmocked darwin test would spawn it for real.
const macHelperMock = vi.hoisted(() => ({
  macWatcherSpawnSpec: vi.fn((): { command: string; args: string[] } | null => null)
}))
vi.mock('./mac-helper', () => macHelperMock)

// On GitHub's Windows machine the program is really there: these tests say themselves whether there is one.
const winHelperMock = vi.hoisted(() => ({ winHelperSpec: vi.fn(), refuseWinHelper: vi.fn() }))
vi.mock('./infra/process/win-helper', () => ({ ...winHelperMock, WIN_HELPER_ANSWER_MS: 10_000 }))

// A real process unless a test puts fake children in its place.
const spawnMock = vi.hoisted(() => ({ fake: null as null | ((command: string) => unknown) }))
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return {
    ...actual,
    spawn: (command: string, args: string[], options: SpawnOptions) =>
      spawnMock.fake ? spawnMock.fake(command) : actual.spawn(command, args, options)
  }
})

import { parseForegroundLine, startForegroundWatcher, winWatcherSpawnSpec } from './foreground-watcher'

// Accepts either separator so the assertion holds when a non-Windows host resolves the pinned path.
const ABSOLUTE_SYSTEM32_POWERSHELL =
  /^[A-Za-z]:[\\/](.+[\\/])?System32[\\/]WindowsPowerShell[\\/]v1\.0[\\/]powershell\.exe$/i

beforeEach(() => {
  macHelperMock.macWatcherSpawnSpec.mockReturnValue(null)
  winHelperMock.winHelperSpec.mockReset().mockReturnValue(null)
  winHelperMock.refuseWinHelper.mockReset()
  spawnMock.fake = null
})

describe('parseForegroundLine', () => {
  it('parses HWND / PID / title', () => {
    expect(parseForegroundLine('12345\t678\tVisual Studio Code')).toEqual({
      windowId: '12345',
      pid: 678,
      title: 'Visual Studio Code'
    })
  })

  it('accepts an empty title (untitled / secure window)', () => {
    expect(parseForegroundLine('999\t1\t')).toEqual({ windowId: '999', pid: 1, title: '' })
  })

  it('strips a trailing CR/LF from the line', () => {
    expect(parseForegroundLine('7\t3\tNotepad\r\n')?.title).toBe('Notepad')
  })

  it('keeps everything after the second tab as the title', () => {
    // The watcher script strips tabs from titles, but joining is safe if one ever slips through.
    expect(parseForegroundLine('1\t2\ta\tb')?.title).toBe('a\tb')
  })

  it('parses the mac helper shape too — bundle id as windowId, app name as title (live-verified)', () => {
    expect(parseForegroundLine('com.apple.finder\t769\tFinder')).toEqual({
      windowId: 'com.apple.finder',
      pid: 769,
      title: 'Finder'
    })
  })

  it('returns null for blank, malformed, or non-numeric-pid lines', () => {
    expect(parseForegroundLine('')).toBeNull()
    expect(parseForegroundLine('   ')).toBeNull()
    expect(parseForegroundLine('no-tabs-here')).toBeNull()
    expect(parseForegroundLine('12345\tNaNpid\ttitle')).toBeNull()
    expect(parseForegroundLine('\t5\ttitle')).toBeNull() // empty hwnd
  })
})

describe('winWatcherSpawnSpec — powershell is pinned to System32', () => {
  // Regression: the watcher used to spawn a bare 'powershell.exe'. Windows' CreateProcess searches the
  // current working directory before PATH, so a bare name runs an attacker-planted powershell.exe if the
  // app is ever launched from an attacker-writable cwd (win-security.ts states the invariant).
  it('spawns the absolute %SystemRoot%\\System32 powershell, never a bare name', () => {
    const spec = winWatcherSpawnSpec()
    expect(spec.command).toMatch(ABSOLUTE_SYSTEM32_POWERSHELL)
    expect(spec.command).not.toBe('powershell.exe')
    expect(spec.command).not.toBe('powershell')
  })

  it('still passes the encoded watcher script (the pinning did not change the payload)', () => {
    const spec = winWatcherSpawnSpec()
    expect(spec.args.slice(0, 5)).toEqual([
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-EncodedCommand'
    ])
    expect(Buffer.from(spec.args[5], 'base64').toString('utf16le')).toContain('GetForegroundWindow')
  })
})

describe('startForegroundWatcher — platforms without a producer', () => {
  it('linux: inert handle that never fires and never spawns anything', () => {
    let fired = 0
    const w = startForegroundWatcher(() => fired++, { platform: 'linux' })
    expect(w.current()).toBeNull()
    expect(fired).toBe(0)
    expect(() => w.stop()).not.toThrow() // stop is a safe no-op
  })

  it('darwin WITHOUT the bundled helper: inert handle (pre-helper mac behavior)', () => {
    macHelperMock.macWatcherSpawnSpec.mockReturnValue(null)
    let fired = 0
    const w = startForegroundWatcher(() => fired++, { platform: 'darwin' })
    expect(w.current()).toBeNull()
    expect(fired).toBe(0)
    expect(() => w.stop()).not.toThrow()
  })
})

describe('startForegroundWatcher — darwin with the helper present', () => {
  it('consumes the helper spawn spec and emits parsed app-activation events', async () => {
    // Fake the helper with a node one-liner speaking the exact TSV protocol, staying alive afterwards
    // (so the exit-triggered restart path stays quiet during the assertion window).
    macHelperMock.macWatcherSpawnSpec.mockReturnValue({
      command: process.execPath,
      args: ['-e', 'process.stdout.write("com.apple.finder\\t769\\tFinder\\n");setTimeout(()=>{},30000)']
    })
    const events: Array<{ windowId: string; pid: number; title: string }> = []
    const w = startForegroundWatcher((info) => events.push(info), { platform: 'darwin' })
    try {
      await vi.waitFor(() => expect(events.length).toBeGreaterThan(0), { timeout: 5000 })
      expect(events[0]).toEqual({ windowId: 'com.apple.finder', pid: 769, title: 'Finder' })
      expect(w.current()).toEqual(events[0])
    } finally {
      w.stop()
    }
  })
})

/**
 * MQA-181 — screen-preprocess drops its cached description on a focus change and refuses to serve one for
 * the wrong window; both guards are fed by THIS watcher. A watcher that is inert or has given up therefore
 * has to say so, or the engine downstream keeps answering about the window the user already left.
 */
describe('startForegroundWatcher — health reporting (MQA-181)', () => {
  it('MQA-181 — linux: the inert handle reports itself unhealthy', () => {
    const w = startForegroundWatcher(() => {}, { platform: 'linux' })
    expect(w.healthy()).toBe(false)
  })

  it('MQA-181 — darwin without the bundled helper: the inert handle reports itself unhealthy', () => {
    macHelperMock.macWatcherSpawnSpec.mockReturnValue(null)
    const w = startForegroundWatcher(() => {}, { platform: 'darwin' })
    expect(w.healthy()).toBe(false)
  })

  it('MQA-181 — a live watcher is healthy, and stopping it makes it unhealthy again', async () => {
    macHelperMock.macWatcherSpawnSpec.mockReturnValue({
      command: process.execPath,
      args: ['-e', 'process.stdout.write("com.apple.finder\\t769\\tFinder\\n");setTimeout(()=>{},30000)']
    })
    const events: Array<{ windowId: string }> = []
    const w = startForegroundWatcher((info) => events.push(info), { platform: 'darwin' })
    try {
      await vi.waitFor(() => expect(events.length).toBeGreaterThan(0), { timeout: 5000 })
      expect(w.healthy()).toBe(true)
    } finally {
      w.stop()
    }
    expect(w.healthy()).toBe(false)
  })

  it('MQA-181 — an unspawnable producer gives up after the restart budget instead of claiming health forever', async () => {
    // ENOENT arrives on the async 'error' event, where node emits 'close' rather than 'exit' — the only
    // restart path used to hang off 'exit', so this watcher was dead on the first attempt while still
    // reporting nothing. Fake timers skip the 2s backoff between the bounded retries.
    macHelperMock.macWatcherSpawnSpec.mockReturnValue({
      command: join(__dirname, 'metis-no-such-watcher-binary'),
      args: []
    })
    const errors: string[] = []
    vi.useFakeTimers()
    try {
      const w = startForegroundWatcher(() => {}, {
        platform: 'darwin',
        onError: (m) => errors.push(m)
      })
      // 6 attempts = the initial spawn + MAX_RESTARTS; each needs its async 'error' turn plus the backoff.
      for (let i = 0; i < 7; i++) await vi.advanceTimersByTimeAsync(2100)
      expect(w.healthy()).toBe(false)
      expect(errors.join(' ')).toContain('giving up')
      w.stop()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('startForegroundWatcher on Windows: the program first, PowerShell the moment it fails', () => {
  const PROGRAM = 'metis-win-helper.exe'

  type FakeChild = EventEmitter & { command: string; stdout: EventEmitter; stderr: EventEmitter; kill: () => void }
  let children: FakeChild[]
  const commands = (): string[] => children.map((c) => (c.command === PROGRAM ? 'program' : 'powershell'))
  const say = (child: FakeChild, text: string): void => void child.stdout.emit('data', text)

  function fakeChild(command: string): FakeChild {
    const stdout = Object.assign(new EventEmitter(), { setEncoding: () => {} })
    const child = Object.assign(new EventEmitter(), {
      command,
      stdout,
      stderr: new EventEmitter(),
      kill: vi.fn()
    })
    children.push(child)
    return child
  }

  function watch(onError: (message: string) => void = () => {}) {
    const events: string[] = []
    const watcher = startForegroundWatcher((info) => events.push(info.windowId), { platform: 'win32', onError })
    return { watcher, events }
  }

  beforeEach(() => {
    vi.useFakeTimers()
    children = []
    spawnMock.fake = fakeChild
    // As the real module: a refused job has no program any more.
    let refused = false
    winHelperMock.winHelperSpec.mockImplementation((job: string, args: string[]) =>
      refused ? null : { command: PROGRAM, args: [job, ...args] }
    )
    winHelperMock.refuseWinHelper.mockImplementation(() => {
      refused = true
    })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('runs the program for this process id, and PowerShell when there is no program', () => {
    watch().watcher.stop()
    expect(winHelperMock.winHelperSpec).toHaveBeenCalledWith('watch-frontmost', [String(process.pid)])
    winHelperMock.winHelperSpec.mockImplementation(() => null)
    watch().watcher.stop()
    expect(commands()).toEqual(['program', 'powershell'])
  })

  it.each([
    ['ends before its first line', (c: FakeChild) => c.emit('exit', 3)],
    ['errors without an exit', (c: FakeChild) => c.emit('error', new Error('spawn EACCES'))],
    ['writes something else', (c: FakeChild) => say(c, 'thread panicked\n')]
  ])('a program that %s is refused and PowerShell starts at once', (_label, fail) => {
    const onError = vi.fn()
    const { watcher, events } = watch(onError)
    fail(children[0])
    expect(commands()).toEqual(['program', 'powershell'])
    expect(winHelperMock.refuseWinHelper).toHaveBeenCalledTimes(1)
    expect(winHelperMock.refuseWinHelper.mock.calls[0][0]).toBe('watch-frontmost')
    expect(children[0].kill).toHaveBeenCalled()
    say(children[0], '1\t1\tlate\n')
    say(children[1], '2\t2\tNotepad\n')
    expect(events).toEqual(['2'])
    expect(watcher.healthy()).toBe(true)
    expect(onError).not.toHaveBeenCalled()
    watcher.stop()
  })

  it('a program that ends after its first line is followed by PowerShell at once', () => {
    const { watcher, events } = watch()
    say(children[0], '1\t1\tWord\n')
    children[0].emit('exit', 101)
    say(children[1], '2\t2\tNotepad\n')
    expect(events).toEqual(['1', '2'])
    watcher.stop()
  })

  it('a program that cannot be started at all is followed by PowerShell at once', () => {
    spawnMock.fake = (command) => {
      if (command === PROGRAM) throw new Error('spawn UNKNOWN')
      return fakeChild(command)
    }
    const { watcher } = watch()
    expect(commands()).toEqual(['powershell'])
    expect(winHelperMock.refuseWinHelper).toHaveBeenCalledTimes(1)
    watcher.stop()
  })

  it('a program that stays silent is refused; one that spoke may stay silent for hours', () => {
    const silent = watch()
    vi.advanceTimersByTime(10_000)
    expect(commands()).toEqual(['program', 'powershell'])
    expect(children[0].kill).toHaveBeenCalled()
    silent.watcher.stop()

    children = []
    winHelperMock.refuseWinHelper.mockReset()
    winHelperMock.winHelperSpec.mockImplementation(() => ({ command: PROGRAM, args: [] }))
    const spoke = watch()
    say(children[0], '1\t1\tWord\n')
    vi.advanceTimersByTime(3_600_000)
    expect(commands()).toEqual(['program'])
    expect(winHelperMock.refuseWinHelper).not.toHaveBeenCalled()
    spoke.watcher.stop()
  })

  it('the failed program uses none of the five restarts', () => {
    const errors: string[] = []
    const { watcher } = watch((message) => errors.push(message))
    children[0].emit('exit', 3)
    for (let attempt = 1; attempt <= 6; attempt++) {
      expect(watcher.healthy()).toBe(true)
      children[attempt].emit('exit', 1)
      vi.advanceTimersByTime(2_000)
    }
    expect(commands()).toEqual(['program', ...Array(6).fill('powershell')])
    expect(watcher.healthy()).toBe(false)
    expect(errors.at(-1)).toContain('giving up')
    watcher.stop()
  })

  it('stop() is not a failure of the program, before or after its first line', () => {
    const { watcher } = watch()
    watcher.stop()
    children[0].emit('exit', null)
    vi.advanceTimersByTime(60_000)
    expect(commands()).toEqual(['program'])
    expect(winHelperMock.refuseWinHelper).not.toHaveBeenCalled()
  })

  it('stop() in the moment of the changeover leaves no PowerShell behind', () => {
    const { watcher } = watch()
    winHelperMock.refuseWinHelper.mockImplementation(() => watcher.stop())
    children[0].emit('exit', 3)
    vi.advanceTimersByTime(60_000)
    expect(commands()).toEqual(['program'])
  })

  it('of two watchers, the one whose program still runs keeps it and changes over when it ends itself', () => {
    const first = watch()
    const second = watch()
    say(children[1], '1\t1\tWord\n')
    children[0].emit('exit', 3)
    expect(children[1].kill).not.toHaveBeenCalled()
    say(children[1], '2\t2\tExcel\n')
    children[1].emit('exit', 101)
    say(children[3], '3\t3\tNotepad\n')
    expect(commands()).toEqual(['program', 'program', 'powershell', 'powershell'])
    expect(second.events).toEqual(['1', '2', '3'])
    first.watcher.stop()
    second.watcher.stop()
  })
})
