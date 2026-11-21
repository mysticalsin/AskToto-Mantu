/**
 * Loop 4 red tests. The 3000 ms deadline calls app.exit before child processes stop, and
 * window-visibility.json still stores more than bounds.
 */
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DATA_STORES } from '@shared/data-store-inventory'
import { installAppQuitLifecycle, QUIT_DEADLINE_MS, QUIT_FLUSH_CEILING_MS } from './app-quit-lifecycle'
import { presentOverlayWindow, type PresentableWindow } from './window-present'
import { createQuitTrace } from './quit-trace'

type SignalChild = { name: string; signals: string[]; kill(signal: NodeJS.Signals): void }

function fakeChild(name: string, log: string[]): SignalChild {
  const child: SignalChild = {
    name,
    signals: [],
    kill(signal) {
      child.signals.push(signal)
      log.push(`${name}:${signal}`)
    }
  }
  return child
}

class DeadlineApp extends EventEmitter {
  quits = 0
  exitCode: number | null = null

  quit(): void {
    this.quits += 1
    const event = {
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true
      }
    }
    this.emit('before-quit', event)
    if (event.defaultPrevented) return
    this.emit('will-quit')
    this.emit('quit')
  }

  exit(code = 0): void {
    this.exitCode = code
    this.emit('exit', code)
  }

  isReady(): boolean {
    return true
  }

  getPath(): string {
    return '/private-test-profile'
  }
}

function hangingQuit(app: DeadlineApp, log: string[], children: SignalChild[]) {
  return installAppQuitLifecycle(app, {
    speechPackDesktop: () => ({
      beforeQuit(event) {
        event.preventDefault()
      }
    }),
    beginInputShutdown: () => undefined,
    quitTrace: createQuitTrace(false, () => undefined),
    isQuitFlushDone: () => true,
    markQuitFlushDone: () => undefined,
    meetingFlushPending: () => false,
    window: () => null,
    hotkeyChannel: 'hotkey',
    speechDesktop: () => null,
    invalidateCloudSttOwner: () => log.push('owner'),
    shutdownInputSessions: () => undefined,
    stopOwnedChildren: () => {
      for (const child of children) child.kill('SIGTERM')
      for (const child of children) child.kill('SIGKILL')
      log.push('children-stopped')
    },
    setBootPowerSaveBlock: () => undefined,
    endBootWatch: () => undefined,
    globalShortcut: { unregisterAll: () => undefined },
    notifTimer: () => null,
    backgroundTimers: [],
    observability: () => null,
    uptime: () => 1,
    wrapLifecycleListener: (_name, listener) => listener,
    warn: () => undefined
  })
}

describe('deadline exit stops every fake child first', () => {
  afterEach(() => vi.useRealTimers())

  it('SIGTERM then SIGKILL, then the speech owner, then app.exit, inside 3000 ms', async () => {
    vi.useFakeTimers()
    const log: string[] = []
    const children = [fakeChild('speech', log), fakeChild('model', log), fakeChild('capture', log)]
    const app = new DeadlineApp()
    app.on('exit', () => log.push('exit'))
    hangingQuit(app, log, children)

    app.quit()
    const bounds = [0, 1, QUIT_FLUSH_CEILING_MS - 1, QUIT_FLUSH_CEILING_MS, QUIT_DEADLINE_MS - 1]
    let last = 0
    for (const at of bounds) {
      await vi.advanceTimersByTimeAsync(at - last)
      last = at
      expect(app.exitCode).toBeNull()
      expect(log).not.toContain('exit')
      for (const child of children) expect(child.signals).toEqual([])
    }
    await vi.advanceTimersByTimeAsync(1)
    expect(app.exitCode).toBe(0)
    const exitAt = log.indexOf('exit')
    expect(exitAt).toBeGreaterThan(-1)
    expect(log.indexOf('owner')).toBeGreaterThan(-1)
    expect(log.indexOf('owner')).toBeLessThan(exitAt)
    expect(log.indexOf('children-stopped')).toBeLessThan(log.indexOf('owner'))
    for (const child of children) {
      expect(child.signals).toEqual(['SIGTERM', 'SIGKILL'])
      expect(log.indexOf(`${child.name}:SIGKILL`)).toBeLessThan(exitAt)
      expect(log.indexOf(`${child.name}:SIGTERM`)).toBeLessThan(log.indexOf(`${child.name}:SIGKILL`))
    }
    expect(QUIT_DEADLINE_MS).toBe(3_000)
    expect(last + 1).toBe(QUIT_DEADLINE_MS)
  })
})

describe('window-visibility.json is bounds and an erased inventory row', () => {
  it('writes bounds only', () => {
    const userData = mkdtempSync(join(tmpdir(), 'metis-vis-'))
    const win = {
      isVisible: () => false,
      isMinimized: () => false,
      getOpacity: () => 1,
      getBounds: () => ({ x: 1, y: 2, width: 1800, height: 1169 }),
      setAlwaysOnTop: () => undefined,
      setVisibleOnAllWorkspaces: () => undefined,
      setContentProtection: () => undefined
    } as PresentableWindow
    presentOverlayWindow(win, {
      platform: 'darwin',
      userData,
      contentProtected: true,
      now: () => 0,
      osOnScreen: false,
      screen: {
        getCursorScreenPoint: () => ({ x: 10, y: 10 }),
        getDisplayNearestPoint: () => ({ bounds: { x: 0, y: 0, width: 1800, height: 1169 } })
      }
    })
    const disk = JSON.parse(readFileSync(join(userData, 'logs', 'window-visibility.json'), 'utf8')) as Record<
      string,
      unknown
    >
    expect(Object.keys(disk)).toEqual(['bounds'])
    expect(disk.bounds).toEqual({ x: 1, y: 2, width: 1800, height: 1169 })
  })

  it('is in the inventory and the erasure set', () => {
    const entry = DATA_STORES.find((row) => row.names?.includes('window-visibility.json'))
    expect(entry?.erase).toBe('delete')
    expect(entry?.paths).toContain('logs/window-visibility.json')
  })
})
