import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { app, type BrowserWindow } from 'electron'
import { getUpdateState, initAutoUpdate, resetUpdateLifecycleForTests } from './updater'

vi.mock('electron')
vi.mock('./win-security', () => ({ readTrustedAdminManaged: vi.fn((): string | null => null) }))
vi.mock('node:fs', () => ({ readFileSync: vi.fn(() => 'provider: github\nowner: example\n') }))

class FakeAutoUpdater extends EventEmitter {
  logger: unknown = null
  autoDownload = true
  autoInstallOnAppQuit = true
  checkForUpdates = vi.fn(async () => null)
  downloadUpdate = vi.fn(async () => null)
  quitAndInstall = vi.fn()
  setFeedURL = vi.fn()
  removeAllListeners(event?: string): this {
    return super.removeAllListeners(event)
  }
}

/**
 * BUG-H-T1131-011. initAutoUpdate must register one will-quit path that both stops the idle poll
 * and clears the 6h recheck. Two stacked will-quit listeners are the bug. Not a Soft-max PASS.
 */
describe('updater will-quit is a single path', () => {
  const electronApp = app as unknown as { isPackaged?: boolean }
  const proc = process as NodeJS.Process & { resourcesPath?: string }
  let fake: FakeAutoUpdater
  let moduleId: string
  let restorePlatform: () => void

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    resetUpdateLifecycleForTests()
    vi.mocked(app.on).mockClear()
    electronApp.isPackaged = true
    proc.resourcesPath = '/tmp/asktoto-updater-resources'
    fake = new FakeAutoUpdater()
    moduleId = require.resolve('electron-updater')
    require.cache[moduleId] = {
      id: moduleId,
      filename: moduleId,
      loaded: true,
      exports: { autoUpdater: fake }
    } as never
    const original = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
    restorePlatform = () => {
      if (original) Object.defineProperty(process, 'platform', original)
    }
  })

  afterEach(() => {
    restorePlatform()
    delete require.cache[moduleId]
    delete electronApp.isPackaged
    Reflect.deleteProperty(proc, 'resourcesPath')
    resetUpdateLifecycleForTests()
    vi.useRealTimers()
  })

  it('one will-quit listener stops the idle poll and clears the recheck interval', () => {
    initAutoUpdate(() => ({ webContents: { send: vi.fn() } }) as unknown as BrowserWindow, {
      busyReasons: () => ['meeting'],
      userDataDir: () => 'userdata'
    })
    fake.emit('update-available', { version: '99.0.0' })
    expect(getUpdateState().phase).toBe('available-deferred')
    expect(vi.getTimerCount()).toBe(2)
    const willQuit = vi.mocked(app.on).mock.calls.filter((call) => String(call[0]) === 'will-quit')
    expect(willQuit).toHaveLength(1)
    const listener = willQuit[0]?.[1]
    expect(typeof listener).toBe('function')
    ;(listener as () => void)()
    expect(vi.getTimerCount()).toBe(0)
  })
})
