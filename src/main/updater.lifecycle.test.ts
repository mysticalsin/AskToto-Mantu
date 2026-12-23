import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// G86 — download and install are separate steps; an install never closes a meeting or a running task; a staged
// download is verified before it can install; a boot after an install re-checks the helpers.
vi.mock('electron')
vi.mock('./win-security', () => ({ readTrustedAdminManaged: vi.fn((): string | null => null) }))
vi.mock('node:fs', () => ({ readFileSync: vi.fn(() => 'provider: github\nowner: mysticalsin\n') }))
// The install receipt has its own suite (update/update-receipt.test.ts); here it is recorded, not written.
vi.mock('./update/update-receipt', () => ({
  readInstallReceipt: vi.fn(async () => null),
  writeInstallReceipt: vi.fn(async () => {}),
  clearInstallReceipt: vi.fn(async () => {}),
  readFailedVersion: vi.fn(async () => null),
  writeFailedVersion: vi.fn(async () => {})
}))

import { app, Notification, type BrowserWindow } from 'electron'
import { IPC } from '@shared/ipc'
import { isHelperQuarantined, setHelperTrust } from './update/helper-quarantine'
import {
  clearInstallReceipt,
  readFailedVersion,
  readInstallReceipt,
  writeFailedVersion,
  writeInstallReceipt
} from './update/update-receipt'
import { readTrustedAdminManaged } from './win-security'
import {
  checkForUpdateNow,
  getUpdateState,
  initAutoUpdate,
  reconcileAfterUpdate,
  requestInstall,
  resetUpdateLifecycleForTests,
  startUpdateDownload
} from './updater'
import { configureMeetingQuiet, resetMeetingQuietForTests } from './infra/scheduler/meeting-quiet'

class FakeAutoUpdater extends EventEmitter {
  logger: unknown = null
  autoDownload = true
  autoInstallOnAppQuit = true
  checkForUpdates = vi.fn(
    async (): Promise<{ downloadPromise?: Promise<unknown> | null; isUpdateAvailable?: boolean } | null> => null
  )
  downloadUpdate = vi.fn(async (): Promise<unknown> => null)
  quitAndInstall = vi.fn()
}

function pinPlatform(value: NodeJS.Platform): () => void {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value, configurable: true })
  return () => {
    if (original) Object.defineProperty(process, 'platform', original)
  }
}

async function flushAsync(): Promise<void> {
  for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r))
}

describe('G86 — update lifecycle', () => {
  const electronApp = app as unknown as { isPackaged?: boolean; name?: string }
  const proc = process as NodeJS.Process & { resourcesPath?: string; windowsStore?: boolean }
  const send = vi.fn()
  const win = { webContents: { send } } as unknown as BrowserWindow
  let fake: FakeAutoUpdater
  let moduleId: string
  let restorePlatform: () => void
  let busy: Array<'meeting' | 'task'> = []
  const GOOD = { fileSize: async () => 10, sha512Base64: async () => 'h' }
  const deps = (verify = GOOD) => ({ busyReasons: () => [...busy], userDataDir: () => 'userdata', verify })
  const offer = (version = '99.0.0'): void => void fake.emit('update-available', { version })
  const download = async (version = '99.0.0'): Promise<void> => {
    fake.emit('update-downloaded', {
      version,
      downloadedFile: `/cache/Metis-${version}.zip`,
      files: [{ url: `Metis-${version}.zip`, sha512: 'h' }]
    })
    await flushAsync()
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    resetUpdateLifecycleForTests()
    busy = []
    send.mockClear()
    vi.mocked(Notification).mockClear()
    vi.mocked(readInstallReceipt).mockReset().mockResolvedValue(null)
    vi.mocked(writeInstallReceipt).mockClear()
    vi.mocked(clearInstallReceipt).mockClear()
    vi.mocked(writeFailedVersion).mockClear()
    vi.mocked(app.on).mockClear()
    electronApp.isPackaged = true
    electronApp.name = 'Métis'
    proc.resourcesPath = 'C:/fake-resources'
    Reflect.deleteProperty(proc, 'windowsStore')
    fake = new FakeAutoUpdater()
    moduleId = require.resolve('electron-updater')
    require.cache[moduleId] = {
      id: moduleId,
      filename: moduleId,
      loaded: true,
      exports: { autoUpdater: fake }
    } as never
    restorePlatform = pinPlatform('linux')
  })

  afterEach(() => {
    restorePlatform()
    delete require.cache[moduleId]
    delete electronApp.isPackaged
    Reflect.deleteProperty(proc, 'resourcesPath')
    resetUpdateLifecycleForTests()
    vi.useRealTimers()
  })

  it('downloads and installs are separate: both flags are turned off', () => {
    initAutoUpdate(() => win, deps())
    expect(fake.autoDownload).toBe(false)
    expect(fake.autoInstallOnAppQuit).toBe(false)
  })

  it('a background offer downloads when idle, and reaches ready only after verification', async () => {
    initAutoUpdate(() => win, deps())
    offer()
    expect(fake.downloadUpdate).toHaveBeenCalledTimes(1)
    expect(getUpdateState().phase).toBe('downloading')
    expect(fake.autoInstallOnAppQuit).toBe(false)
    await download()
    expect(fake.autoInstallOnAppQuit).toBe(true)
    expect(getUpdateState()).toEqual({ phase: 'ready', version: '99.0.0' })
    expect(send).toHaveBeenCalledWith(IPC.updateDownloaded, { version: '99.0.0', notes: undefined })
  })

  /** electron-updater's BaseUpdater registers its quit installer right after this event, only while the flag is on. */
  const flagWhenQuitInstallerRegisters = (): boolean => {
    initAutoUpdate(() => win, deps())
    offer()
    fake.emit('update-downloaded', {
      version: '99.0.0',
      downloadedFile: '/cache/Metis-99.0.0.zip',
      files: [{ url: 'Metis-99.0.0.zip', sha512: 'h' }]
    })
    return fake.autoInstallOnAppQuit
  }

  it('the quit installer is registered, and stays off until the download is verified', async () => {
    expect(flagWhenQuitInstallerRegisters()).toBe(true)
    await Promise.resolve()
    expect(fake.autoInstallOnAppQuit).toBe(false) // no quit can run before this tick ends
    await flushAsync()
    expect(fake.autoInstallOnAppQuit).toBe(true)
  })

  it('macOS stages for quit as soon as the flag is on, so it is never on before verification', () => {
    restorePlatform()
    restorePlatform = pinPlatform('darwin')
    expect(flagWhenQuitInstallerRegisters()).toBe(false)
  })

  it('during a meeting neither the feed check nor the installer hashing runs; both run after it', async () => {
    let listening = true
    const polls: Array<() => void> = []
    configureMeetingQuiet({
      listening: () => listening,
      strong: false,
      schedule: (run) => {
        polls.push(run)
      }
    })
    const release = async (): Promise<void> => {
      listening = false
      for (const run of polls.splice(0)) run()
      await flushAsync()
    }
    initAutoUpdate(() => win, deps())
    await flushAsync()
    expect(fake.checkForUpdates).not.toHaveBeenCalled()
    await release()
    expect(fake.checkForUpdates).toHaveBeenCalledTimes(1)
    // A download that lands during the next meeting is not hashed until that one is over too.
    listening = true
    offer()
    await download()
    expect(getUpdateState().phase).not.toBe('ready')
    expect(fake.autoInstallOnAppQuit).toBe(false)
    await release()
    await flushAsync()
    expect(getUpdateState().phase).toBe('ready')
    resetMeetingQuietForTests()
  })

  it('a background offer during a meeting waits, then downloads once the app is idle', () => {
    initAutoUpdate(() => win, deps())
    busy = ['meeting']
    offer()
    expect(fake.downloadUpdate).not.toHaveBeenCalled()
    expect(getUpdateState()).toEqual({ phase: 'available-deferred', version: '99.0.0', deferred: ['meeting'] })
    vi.advanceTimersByTime(15_000)
    expect(fake.downloadUpdate).not.toHaveBeenCalled() // still busy
    busy = []
    vi.advanceTimersByTime(15_000)
    expect(fake.downloadUpdate).toHaveBeenCalledTimes(1)
  })

  it('a hash mismatch is rejected: not ready, quit-install stays off, nothing is announced', async () => {
    initAutoUpdate(() => win, deps({ ...GOOD, sha512Base64: async () => 'tampered' }))
    offer()
    await download()
    expect(getUpdateState().phase).toBe('verify-failed')
    expect(fake.autoInstallOnAppQuit).toBe(false)
    expect(send.mock.calls.some((c) => c[0] === IPC.updateDownloaded)).toBe(false)
  })

  it('requestInstall during a meeting does not relaunch and writes no receipt', async () => {
    initAutoUpdate(() => win, deps())
    offer()
    await download()
    vi.mocked(writeInstallReceipt).mockClear() // the receipt left when the update became ready
    busy = ['meeting', 'task']
    expect(await requestInstall()).toEqual({ installed: false, deferred: ['meeting', 'task'] })
    expect(fake.quitAndInstall).not.toHaveBeenCalled()
    expect(writeInstallReceipt).not.toHaveBeenCalled()
    expect(getUpdateState().phase).toBe('install-deferred')
  })

  it('a deferred install is re-offered through the quiet gate when idle, and never relaunches by itself', async () => {
    initAutoUpdate(() => win, deps())
    offer()
    await download()
    busy = ['task']
    await requestInstall()
    vi.mocked(Notification).mockClear()
    busy = []
    vi.advanceTimersByTime(15_000)
    expect(getUpdateState().phase).toBe('ready')
    expect(vi.mocked(Notification)).toHaveBeenCalledWith(expect.objectContaining({ title: 'Update ready to install' }))
    expect(fake.quitAndInstall).not.toHaveBeenCalled()
  })

  it('writes the receipt before quitAndInstall when idle', async () => {
    initAutoUpdate(() => win, deps())
    offer()
    await download()
    expect(await requestInstall()).toEqual({ installed: true })
    expect(vi.mocked(writeInstallReceipt)).toHaveBeenCalledWith('userdata', {
      schema: 1,
      fromVersion: '0.1.0-test',
      toVersion: '99.0.0',
      at: expect.any(Number),
      started: true
    })
    expect(vi.mocked(writeInstallReceipt).mock.invocationCallOrder[0]).toBeLessThan(
      fake.quitAndInstall.mock.invocationCallOrder[0]
    )
  })

  it('does not relaunch when capture starts while the receipt is being written', async () => {
    initAutoUpdate(() => win, deps())
    offer()
    await download()
    vi.mocked(writeInstallReceipt).mockImplementationOnce(async () => {
      busy = ['meeting']
    })
    expect(await requestInstall()).toEqual({ installed: false, deferred: ['meeting'] })
    expect(fake.quitAndInstall).not.toHaveBeenCalled()
    expect(clearInstallReceipt).toHaveBeenCalled()
  })

  it('refuses to install when nothing verified is staged', async () => {
    initAutoUpdate(() => win, deps())
    expect(await requestInstall()).toEqual({ installed: false, reason: 'not-ready' })
    expect(fake.quitAndInstall).not.toHaveBeenCalled()
  })

  it('leaves a receipt as soon as a verified update can install on a quit the user chooses', async () => {
    initAutoUpdate(() => win, deps())
    offer()
    expect(writeInstallReceipt).not.toHaveBeenCalled() // downloaded, not yet verified
    await download()
    expect(writeInstallReceipt).toHaveBeenCalledWith(
      'userdata',
      expect.objectContaining({ fromVersion: '0.1.0-test', toVersion: '99.0.0' })
    )
  })

  // One truth: the offered version and the install-on-quit flag follow the lifecycle, never run ahead of it.
  describe('side state follows the lifecycle', () => {
    const SIX_HOURS = 6 * 60 * 60 * 1000
    const hold = (): { verify: typeof GOOD; release: () => void } => {
      let release: () => void = () => {}
      const verify = {
        fileSize: async () => 10,
        sha512Base64: () =>
          new Promise<string>((res) => {
            release = () => res('h')
          })
      }
      return { verify, release: () => release() }
    }

    it('the 6-hourly check leaves the feed alone while downloading, verifying or ready', async () => {
      const slow = hold()
      initAutoUpdate(() => win, deps(slow.verify))
      offer()
      expect(getUpdateState().phase).toBe('downloading')
      fake.checkForUpdates.mockClear()
      vi.advanceTimersByTime(SIX_HOURS)
      expect(fake.checkForUpdates).not.toHaveBeenCalled()
      await download()
      expect(getUpdateState().phase).toBe('verifying')
      vi.advanceTimersByTime(SIX_HOURS)
      expect(fake.checkForUpdates).not.toHaveBeenCalled()
      slow.release()
      await flushAsync()
      expect(getUpdateState().phase).toBe('ready')
      vi.advanceTimersByTime(SIX_HOURS)
      expect(fake.checkForUpdates).not.toHaveBeenCalled()
    })

    it('the 6-hourly check still runs from a checkable phase', () => {
      initAutoUpdate(() => win, deps())
      fake.emit('error', new Error('offline'))
      expect(getUpdateState().phase).toBe('error')
      fake.checkForUpdates.mockClear()
      vi.advanceTimersByTime(SIX_HOURS)
      expect(fake.checkForUpdates).toHaveBeenCalledTimes(1)
    })

    it('a newer offer that lands mid-download does not poison verification of the staged file', async () => {
      initAutoUpdate(() => win, deps())
      offer('99.0.0')
      offer('99.1.0') // the lifecycle ignores it while downloading
      await download('99.0.0')
      expect(getUpdateState()).toEqual({ phase: 'ready', version: '99.0.0' })
      expect(fake.autoInstallOnAppQuit).toBe(true)
    })

    it('a verification that finishes after the lifecycle left verifying does not arm install-on-quit', async () => {
      const slow = hold()
      initAutoUpdate(() => win, deps(slow.verify))
      offer()
      await download()
      expect(getUpdateState().phase).toBe('verifying')
      fake.emit('error', new Error('boom'))
      expect(getUpdateState().phase).toBe('error')
      slow.release()
      await flushAsync()
      expect(getUpdateState().phase).toBe('error')
      expect(fake.autoInstallOnAppQuit).toBe(false)
      expect(send.mock.calls.some((c) => c[0] === IPC.updateDownloaded)).toBe(false)
      expect(writeInstallReceipt).not.toHaveBeenCalled()
    })

    // Every hash read is held; a test releases them in any order. A result only counts for the download that asked.
    const heldHashes = (): { verify: typeof GOOD; settle: (n: number, hash: string) => void } => {
      const pending: Array<(hash: string) => void> = []
      const verify = {
        fileSize: async () => 10,
        sha512Base64: () => new Promise<string>((res) => void pending.push(res))
      }
      return { verify, settle: (n, hash) => pending[n]?.(hash) }
    }

    it('a stale verification failure does not disarm a newer ready update', async () => {
      const held = heldHashes()
      initAutoUpdate(() => win, deps(held.verify))
      offer()
      await download() // hash 0 is read, and held
      fake.emit('error', new Error('boom'))
      offer() // Download is back: a retry
      await download() // hash 1
      held.settle(1, 'h')
      await flushAsync()
      expect(getUpdateState()).toEqual({ phase: 'ready', version: '99.0.0' })
      expect(fake.autoInstallOnAppQuit).toBe(true)
      held.settle(0, 'tampered') // the first download's verdict arrives late
      await flushAsync()
      expect(getUpdateState()).toEqual({ phase: 'ready', version: '99.0.0' })
      expect(fake.autoInstallOnAppQuit).toBe(true)
      expect(send.mock.calls.some((c) => c[0] === IPC.updateError)).toBe(false)
    })

    it('a stale verification success does not complete a newer download that is still verifying', async () => {
      const held = heldHashes()
      initAutoUpdate(() => win, deps(held.verify))
      offer()
      await download()
      fake.emit('error', new Error('boom'))
      offer()
      await download() // hash 1 is held
      held.settle(0, 'h')
      await flushAsync()
      expect(getUpdateState().phase).toBe('verifying')
      expect(fake.autoInstallOnAppQuit).toBe(false)
      held.settle(1, 'h')
      await flushAsync()
      expect(getUpdateState().phase).toBe('ready')
      expect(fake.autoInstallOnAppQuit).toBe(true)
    })

    it('the 6-hourly check still runs from available-deferred and adopts a newer release', async () => {
      initAutoUpdate(() => win, deps())
      busy = ['meeting']
      offer('99.0.0')
      expect(getUpdateState().phase).toBe('available-deferred')
      fake.checkForUpdates.mockReset().mockImplementation(async () => {
        fake.emit('update-available', { version: '99.1.0' })
        return null
      })
      vi.advanceTimersByTime(SIX_HOURS)
      expect(fake.checkForUpdates).toHaveBeenCalledTimes(1)
      expect(getUpdateState()).toEqual({ phase: 'available-deferred', version: '99.1.0', deferred: ['meeting'] })
      busy = []
      vi.advanceTimersByTime(15_000)
      expect(fake.downloadUpdate).toHaveBeenCalledTimes(1)
      await download('99.1.0')
      expect(getUpdateState()).toEqual({ phase: 'ready', version: '99.1.0' })
    })
  })

  describe('reconcileAfterUpdate — the first boot after an install', () => {
    const receipt = { schema: 1 as const, fromVersion: '2.0.0', toVersion: '2.1.0', at: 1 }
    const run = (currentVersion: string, reverify = vi.fn(async () => [])): Promise<void> =>
      reconcileAfterUpdate({ userDataDir: () => 'userdata', currentVersion, reverify })

    it('still on the old version: the install failed, the prior app is intact, the receipt is cleared', async () => {
      vi.mocked(readInstallReceipt).mockResolvedValue(receipt)
      const reverify = vi.fn(async () => [])
      await run('2.0.0', reverify)
      expect(getUpdateState()).toEqual({ phase: 'install-failed', fromVersion: '2.0.0', version: '2.1.0' })
      expect(reverify).not.toHaveBeenCalled()
      expect(clearInstallReceipt).toHaveBeenCalled()
    })

    it('on the new version: helpers are held back until re-verification passes, then released', async () => {
      vi.mocked(readInstallReceipt).mockResolvedValue(receipt)
      let release: (v: never[]) => void = () => {}
      const reverify = vi.fn(() => new Promise<never[]>((res) => (release = res)))
      const done = reconcileAfterUpdate({ userDataDir: () => 'userdata', currentVersion: '2.1.0', reverify })
      expect(isHelperQuarantined()).toBe(true) // pending from the first synchronous moment
      await flushAsync()
      expect(getUpdateState().phase).toBe('post-verify')
      expect(isHelperQuarantined()).toBe(true) // still pending while the helpers are being checked
      release([])
      await done
      expect(isHelperQuarantined()).toBe(false)
      expect(getUpdateState().phase).toBe('current')
      expect(clearInstallReceipt).toHaveBeenCalled()
    })

    it('a failed re-verification quarantines helpers and offers a guided reinstall of the previous version', async () => {
      vi.mocked(readInstallReceipt).mockResolvedValue(receipt)
      const reverify = vi.fn(async () => [{ id: 'mac-helper', result: 'fail' as const, reason: 'codesign' }])
      await run('2.1.0', reverify as never)
      const state = getUpdateState()
      expect(state.phase).toBe('helpers-quarantined')
      expect(state.rollbackUrl).toBe('https://github.com/mysticalsin/Metis-Releases/releases/tag/v2.0.0')
      expect(isHelperQuarantined()).toBe(true)
      expect(clearInstallReceipt).not.toHaveBeenCalled() // kept so the next boot re-checks
    })

    it('an unexpected version is reported and the receipt cleared', async () => {
      vi.mocked(readInstallReceipt).mockResolvedValue(receipt)
      await run('1.9.0')
      expect(getUpdateState().phase).toBe('unknown-version')
      expect(clearInstallReceipt).toHaveBeenCalled()
    })

    it('no receipt: nothing changes', async () => {
      await run('2.1.0')
      expect(getUpdateState()).toEqual({ phase: 'idle' })
      expect(isHelperQuarantined()).toBe(false)
    })
  })

  // Boot order (lifecycle/boot-post-window.ts): reconcile is started, not awaited, then the updater.
  const boot = async (reverify: () => Promise<Array<{ id: string; result: 'pass' | 'fail' }>>): Promise<void> => {
    void reconcileAfterUpdate({ userDataDir: () => 'userdata', currentVersion: '0.1.0-test', reverify })
    initAutoUpdate(() => win, deps())
    await flushAsync()
  }
  const notices = (): string[] => vi.mocked(Notification).mock.calls.map((c) => (c[0] as { title: string }).title)
  const installed = { schema: 1 as const, fromVersion: '0.0.9', toVersion: '0.1.0-test', at: 1 }

  it('boot order: a failed helper check keeps its rollback link after the updater starts', async () => {
    vi.mocked(readInstallReceipt).mockResolvedValue(installed)
    await boot(async () => [{ id: 'app', result: 'fail' }])
    expect(getUpdateState()).toMatchObject({
      phase: 'helpers-quarantined',
      fromVersion: '0.0.9',
      rollbackUrl: 'https://github.com/mysticalsin/Metis-Releases/releases/tag/v0.0.9'
    })
    expect(clearInstallReceipt).not.toHaveBeenCalled()
  })

  it('boot order: an update that did not install is shown once, then the next launch says nothing', async () => {
    vi.mocked(readInstallReceipt).mockResolvedValueOnce({
      schema: 1,
      fromVersion: '0.1.0-test',
      toVersion: '99.0.0',
      at: 1,
      started: true
    })
    await boot(async () => [])
    expect(notices()).toEqual([expect.stringContaining('not updated')])
    expect(clearInstallReceipt).toHaveBeenCalledTimes(1)
    expect(fake.checkForUpdates).toHaveBeenCalledTimes(1)
    offer()
    expect(fake.downloadUpdate).toHaveBeenCalledTimes(1) // the same release is offered again

    resetUpdateLifecycleForTests()
    vi.mocked(Notification).mockClear()
    await boot(async () => [])
    expect(notices()).toEqual([])
  })

  it('boot order: the first feed check waits for the helper check', async () => {
    vi.mocked(readInstallReceipt).mockResolvedValue(installed)
    let release = (): void => {}
    await boot(
      () =>
        new Promise((resolve) => {
          release = () => resolve([{ id: 'app', result: 'pass' }])
        })
    )
    expect(fake.checkForUpdates).not.toHaveBeenCalled()
    release()
    await flushAsync()
    expect(fake.checkForUpdates).toHaveBeenCalledTimes(1)
  })

  const quarantine = async (): Promise<void> => {
    vi.mocked(readInstallReceipt).mockResolvedValue(installed)
    await boot(async () => [{ id: 'app', result: 'fail' }])
  }

  it('a quarantined install still asks the feed and downloads a strictly newer version', async () => {
    await quarantine()
    expect(fake.checkForUpdates).toHaveBeenCalledTimes(1)
    offer('0.0.9') // the previous version is not newer than the running one
    expect(getUpdateState().phase).toBe('helpers-quarantined')
    expect(fake.downloadUpdate).not.toHaveBeenCalled()
    offer('99.0.0')
    expect(fake.downloadUpdate).toHaveBeenCalledTimes(1)
    expect(getUpdateState().phase).toBe('downloading')
  })

  it('a quarantined install keeps the rollback link while a meeting holds the download back', async () => {
    await quarantine()
    busy = ['meeting']
    offer()
    expect(getUpdateState()).toMatchObject({
      phase: 'helpers-quarantined',
      deferred: ['meeting'],
      rollbackUrl: expect.stringContaining('/v0.0.9')
    })
    expect(fake.downloadUpdate).not.toHaveBeenCalled()
    busy = []
    vi.advanceTimersByTime(15_000)
    expect(fake.downloadUpdate).toHaveBeenCalledTimes(1)
  })

  it('a staged fix that never installs does not forget the quarantine', async () => {
    await quarantine()
    offer()
    vi.mocked(writeInstallReceipt).mockClear()
    await download()
    expect(writeInstallReceipt).toHaveBeenLastCalledWith(
      'userdata',
      expect.objectContaining({ fromVersion: '0.1.0-test', toVersion: '99.0.0', quarantinedFrom: '0.0.9' })
    )
    // Next launch, still on the quarantined version: helpers are checked again and the link points at the good one.
    resetUpdateLifecycleForTests()
    vi.mocked(readInstallReceipt).mockResolvedValue({
      schema: 1,
      fromVersion: '0.1.0-test',
      toVersion: '99.0.0',
      at: 2,
      quarantinedFrom: '0.0.9'
    })
    await boot(async () => [{ id: 'app', result: 'fail' }])
    expect(getUpdateState()).toMatchObject({ phase: 'helpers-quarantined', fromVersion: '0.0.9' })
    expect(isHelperQuarantined()).toBe(true)
  })

  it('offering the rollback link marks the receipt, so going back on purpose raises no notice', async () => {
    await quarantine()
    expect(writeInstallReceipt).toHaveBeenCalledWith('userdata', { ...installed, started: false })
    resetUpdateLifecycleForTests()
    vi.mocked(Notification).mockClear()
    vi.mocked(readInstallReceipt).mockResolvedValue({ ...installed, started: false })
    void reconcileAfterUpdate({ userDataDir: () => 'userdata', currentVersion: '0.0.9', reverify: async () => [] })
    await flushAsync()
    expect(notices()).toEqual([])
    expect(clearInstallReceipt).toHaveBeenCalled()
  })

  it('an update that was staged but never started raises no notice', async () => {
    vi.mocked(readInstallReceipt).mockResolvedValueOnce({
      schema: 1,
      fromVersion: '0.1.0-test',
      toVersion: '99.0.0',
      at: 1,
      started: false
    })
    await boot(async () => [])
    expect(notices()).toEqual([])
  })

  it('a notice that throws does not stop the update check', async () => {
    vi.mocked(Notification).mockImplementationOnce(() => {
      throw new Error('no notification centre')
    })
    vi.mocked(readInstallReceipt).mockResolvedValueOnce({
      schema: 1,
      fromVersion: '0.1.0-test',
      toVersion: '99.0.0',
      at: 1,
      started: true
    })
    await expect(
      reconcileAfterUpdate({ userDataDir: () => 'userdata', currentVersion: '0.1.0-test', reverify: async () => [] })
    ).resolves.toBeUndefined()
  })

  it('a receipt read that never returns holds the first check for 30 s at most', async () => {
    vi.useFakeTimers()
    vi.mocked(readInstallReceipt).mockImplementationOnce(() => new Promise(() => {}))
    void reconcileAfterUpdate({ userDataDir: () => 'userdata', currentVersion: '0.1.0-test', reverify: async () => [] })
    initAutoUpdate(() => win, deps())
    await vi.advanceTimersByTimeAsync(29_000)
    expect(fake.checkForUpdates).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(fake.checkForUpdates).toHaveBeenCalledTimes(1)
  })

  it('a helper check that only takes too long is not known: held until the next launch, nothing recorded as failed', async () => {
    // setImmediate stays real: flushAsync runs on it.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    vi.mocked(readInstallReceipt).mockResolvedValue(installed)
    let release = (): void => {}
    await boot(
      () =>
        new Promise((resolve) => {
          release = () => {
            setHelperTrust('trusted') // what the real check does when it ends
            resolve([{ id: 'app', result: 'pass' }])
          }
        })
    )
    offer() // while the helpers are still being checked nothing is accepted
    expect(fake.downloadUpdate).not.toHaveBeenCalled()
    expect(await startUpdateDownload()).toMatchObject({ started: false })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(getUpdateState().phase).toBe('helpers-quarantined')
    expect(getUpdateState().rollbackUrl).toBeUndefined()
    expect(getUpdateState().helpers).toEqual([{ id: 'reverify', result: 'skipped', reason: 'timeout' }])
    expect(writeFailedVersion).not.toHaveBeenCalled()
    expect(notices()).toEqual([])
    expect(writeInstallReceipt).toHaveBeenLastCalledWith('userdata', { ...installed, started: false })
    expect(isHelperQuarantined()).toBe(true)
    offer() // a newer version is still taken
    await download()
    release()
    await vi.advanceTimersByTimeAsync(0)
    expect(writeInstallReceipt).toHaveBeenLastCalledWith(
      'userdata',
      expect.objectContaining({ toVersion: '99.0.0', quarantinedFrom: '0.0.9' })
    )
    expect(clearInstallReceipt).not.toHaveBeenCalled()
    expect(isHelperQuarantined()).toBe(true)
  })

  it('a failed or unverified newer download puts the rollback link back', async () => {
    await quarantine()
    const link = expect.stringContaining('/v0.0.9')
    offer()
    fake.emit('error', new Error('network'))
    expect(getUpdateState()).toMatchObject({ phase: 'helpers-quarantined', rollbackUrl: link })
    offer()
    fake.emit('update-downloaded', { version: '99.0.0', downloadedFile: '/cache/x.zip', files: [] })
    await flushAsync()
    expect(getUpdateState()).toMatchObject({ phase: 'helpers-quarantined', rollbackUrl: link })
  })

  it('the version that failed is remembered across the rollback and not taken again; a higher one is', async () => {
    await quarantine()
    expect(writeFailedVersion).toHaveBeenCalledWith('userdata', '0.1.0-test')
    // Back on the previous version by hand: the feed still offers the one that failed.
    resetUpdateLifecycleForTests()
    fake.downloadUpdate.mockClear()
    vi.mocked(readInstallReceipt).mockResolvedValue(null)
    vi.mocked(readFailedVersion).mockResolvedValueOnce('99.0.0')
    await boot(async () => [])
    offer('99.0.0')
    expect(fake.downloadUpdate).not.toHaveBeenCalled()
    offer('99.0.1')
    expect(fake.downloadUpdate).toHaveBeenCalledTimes(1)
  })

  it('the failed-version answer is never given for the version that is running', async () => {
    const { net } = await import('electron')
    vi.mocked(net.fetch).mockResolvedValue({
      ok: true,
      json: async () => ({ tag_name: 'v0.1.0-test', assets: [] })
    } as unknown as Response)
    vi.mocked(readFailedVersion).mockResolvedValueOnce('0.1.0-test')
    await boot(async () => [])
    expect(await checkForUpdateNow()).toMatchObject({ ok: true, available: false })
  })

  it('a Store copy gets no reinstall link, and is told about the Store', async () => {
    proc.windowsStore = true
    await quarantine()
    expect(getUpdateState()).toMatchObject({ phase: 'helpers-quarantined', channel: 'store' })
    expect(getUpdateState().rollbackUrl).toBeUndefined()
    expect(vi.mocked(Notification)).toHaveBeenCalledWith(
      expect.objectContaining({ body: expect.stringContaining('Microsoft Store') })
    )
  })

  it('a company-managed install gets no reinstall link', async () => {
    vi.mocked(readTrustedAdminManaged).mockReturnValue('{"disableAutoUpdate": true}')
    try {
      await quarantine()
      expect(getUpdateState().phase).toBe('helpers-quarantined')
      expect(getUpdateState().rollbackUrl).toBeUndefined()
    } finally {
      vi.mocked(readTrustedAdminManaged).mockReturnValue(null)
    }
  })
})

describe('G86 — an explicit Download works at any time', () => {
  it('starts the download itself even while a meeting is recording', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    resetUpdateLifecycleForTests()
    const electronApp = app as unknown as { isPackaged?: boolean }
    electronApp.isPackaged = true
    const fake = new FakeAutoUpdater()
    const moduleId = require.resolve('electron-updater')
    require.cache[moduleId] = {
      id: moduleId,
      filename: moduleId,
      loaded: true,
      exports: { autoUpdater: fake }
    } as never
    const restore = pinPlatform('linux')
    try {
      const { net } = await import('electron')
      vi.mocked(net.fetch).mockResolvedValue({
        ok: true,
        json: async () => ({
          tag_name: 'v99.0.0',
          assets: [
            { name: 'Metis-99.0.0.dmg' },
            { name: 'Metis-Setup-99.0.0.exe' },
            { name: 'Metis-Native-99.0.0.zip' }
          ]
        })
      } as unknown as Response)
      initAutoUpdate(() => ({ webContents: { send: vi.fn() } }) as unknown as BrowserWindow, {
        busyReasons: () => ['meeting']
      })
      fake.checkForUpdates.mockImplementation(async () => {
        fake.emit('update-available', { version: '99.0.0' })
        return { isUpdateAvailable: true }
      })
      expect(await startUpdateDownload()).toEqual({ started: true })
      expect(fake.downloadUpdate).toHaveBeenCalledTimes(1)
      expect(getUpdateState().phase).toBe('downloading')
    } finally {
      restore()
      delete require.cache[moduleId]
      delete electronApp.isPackaged
      resetUpdateLifecycleForTests()
      vi.useRealTimers()
    }
  })
})

// electron-updater resolves downloadPromise right after it emits 'update-downloaded', so the promise settles while
// the staged-file hash is still being read. The Settings download the user is watching must still hear the result.
describe('G86: a watched download reports its verification result', () => {
  const electronApp = app as unknown as { isPackaged?: boolean }
  const proc = process as NodeJS.Process & { resourcesPath?: string }
  const send = vi.fn()
  let fake: FakeAutoUpdater
  let moduleId: string
  let restore: () => void
  let release: (hash: string) => void

  const run = async (hash: string): Promise<void> => {
    const { net } = await import('electron')
    vi.mocked(net.fetch).mockResolvedValue({
      ok: true,
      json: async () => ({
        tag_name: 'v99.0.0',
        assets: [{ name: 'Metis-99.0.0.dmg' }, { name: 'Metis-Setup-99.0.0.exe' }, { name: 'Metis-Native-99.0.0.zip' }]
      })
    } as unknown as Response)
    initAutoUpdate(() => ({ webContents: { send } }) as unknown as BrowserWindow, {
      busyReasons: () => [],
      userDataDir: () => 'userdata',
      verify: {
        fileSize: async () => 10,
        sha512Base64: () => new Promise<string>((res) => (release = res))
      }
    })
    let settle: () => void = () => {}
    const downloadPromise = new Promise<unknown>((res) => (settle = () => res(null)))
    fake.checkForUpdates.mockImplementation(async () => {
      fake.emit('update-available', { version: '99.0.0' })
      return { downloadPromise, isUpdateAvailable: true }
    })
    expect(await startUpdateDownload()).toEqual({ started: true })
    fake.emit('update-downloaded', {
      version: '99.0.0',
      downloadedFile: '/cache/Metis-99.0.0.zip',
      files: [{ url: 'Metis-99.0.0.zip', sha512: 'h' }]
    })
    await flushAsync()
    settle() // electron-updater resolves the download promise while verification is still reading the file
    await flushAsync()
    release(hash)
    await flushAsync()
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    resetUpdateLifecycleForTests()
    send.mockClear()
    vi.mocked(Notification).mockClear()
    electronApp.isPackaged = true
    proc.resourcesPath = 'C:/fake-resources'
    fake = new FakeAutoUpdater()
    moduleId = require.resolve('electron-updater')
    require.cache[moduleId] = {
      id: moduleId,
      filename: moduleId,
      loaded: true,
      exports: { autoUpdater: fake }
    } as never
    restore = pinPlatform('linux')
  })

  afterEach(() => {
    restore()
    delete require.cache[moduleId]
    delete electronApp.isPackaged
    Reflect.deleteProperty(proc, 'resourcesPath')
    resetUpdateLifecycleForTests()
    vi.useRealTimers()
  })

  it('a verification failure after the promise settled still reaches the renderer', async () => {
    await run('tampered')
    expect(getUpdateState().phase).toBe('verify-failed')
    expect(send).toHaveBeenCalledWith(IPC.updateError, { message: expect.stringContaining('could not be verified') })
  })

  it('a verified download the user started raises no OS notification', async () => {
    await run('h')
    expect(getUpdateState().phase).toBe('ready')
    expect(vi.mocked(Notification)).not.toHaveBeenCalled()
  })
})
