import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CAPTURE_RIGHTS_IPC } from '@shared/capture-rights'
import { IPC } from '@shared/ipc'

// openExternal is a plain function: a vi.fn() attaches `.then`, which would hide an unhandledRejection.
const screenAsk = vi.hoisted(() => ({ order: [] as string[] }))
const electron = vi.hoisted(() => ({
  openCalls: [] as string[],
  openExternal: (_url: string): Promise<void> => Promise.resolve(),
  handle: vi.fn()
}))

vi.mock('electron', () => ({
  app: {
    on: vi.fn(),
    getName: () => 'Metis',
    getPath: (name: string) => `/tmp/asktoto-test/${name}`,
    isPackaged: false,
    getFileIcon: vi.fn(async () => ({ isEmpty: () => true, toDataURL: () => '' })),
    relaunch: vi.fn(),
    quit: vi.fn()
  },
  ipcMain: { handle: electron.handle, on: vi.fn() },
  shell: { openExternal: (url: string) => electron.openExternal(url), showItemInFolder: vi.fn() },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  screen: {
    getCursorScreenPoint: () => ({ x: 0, y: 0 }),
    getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 800, height: 600 } })
  },
  systemPreferences: {
    getMediaAccessStatus: () => 'denied',
    askForMediaAccess: async () => false
  },
  desktopCapturer: { getSources: async () => [] }
}))
vi.mock('../logger', () => ({
  auditLog: vi.fn(),
  mainLog: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
  setAuditActor: vi.fn()
}))
vi.mock('../permission-repair', () => ({ repairScreenPermission: vi.fn() }))
vi.mock('../infra/process/exec-file', () => ({ execFileNoShell: vi.fn() }))
vi.mock('../capture-permissions/screen-permission-runtime', () => ({
  APP_BUNDLE_ID: 'test',
  screenPermission: vi.fn(),
  probeScreenWithHistory: async () => {
    screenAsk.order.push('prompt')
    return false
  }
}))
vi.mock('../platform-perms', () => ({
  getPlatformPermissions: () => ({ screenRecording: 'not-determined', screenDiagnosis: { state: 'not-asked' } }),
  probeScreenCapture: async () => false
}))

import { permissionSettingsUrl, registerScreenPermissionIpc } from './screen-permission-ipc'
import { registerPermissionHelperIpc } from './permission-helper-ipc'

const MIC_PANE = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone'
const WIN_GRAPHICS = 'ms-settings:privacy-graphicscaptureprogrammatic'

async function rejectionReasons(run: () => void): Promise<unknown[]> {
  const reasons: unknown[] = []
  const onRejection = (reason: unknown): void => {
    reasons.push(reason)
  }
  process.on('unhandledRejection', onRejection)
  try {
    run()
    await new Promise((resolve) => setImmediate(resolve))
    await new Promise((resolve) => setImmediate(resolve))
    await new Promise((resolve) => setTimeout(resolve, 0))
  } finally {
    process.off('unhandledRejection', onRejection)
  }
  return reasons
}

function withPlatform<T>(platform: NodeJS.Platform, run: () => T): T {
  const previous = process.platform
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
  try {
    return run()
  } finally {
    Object.defineProperty(process, 'platform', { value: previous, configurable: true })
  }
}

function lastHandler(channel: string): (event: unknown, kind: unknown) => void {
  const calls = electron.handle.mock.calls.filter((call) => call[0] === channel)
  const last = calls[calls.length - 1]
  if (!last) throw new Error(`no handler for ${channel}`)
  return last[1] as (event: unknown, kind: unknown) => void
}

/** C32 (HIG Privacy): a denied permission opens its exact privacy pane on each platform, and nothing else. */
describe('permissionSettingsUrl', () => {
  it('macOS opens the Privacy & Security anchor for each permission', () => {
    expect(permissionSettingsUrl('darwin', 'microphone')).toBe(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone'
    )
    expect(permissionSettingsUrl('darwin', 'screenRecording')).toBe(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'
    )
  })

  it('Windows opens the per-capability privacy page', () => {
    expect(permissionSettingsUrl('win32', 'microphone')).toBe('ms-settings:privacy-microphone')
    expect(permissionSettingsUrl('win32', 'screenRecording')).toBe('ms-settings:privacy-graphicscaptureprogrammatic')
  })

  it('G10: macOS opens the exact Accessibility, Input Monitoring and Automation anchors', () => {
    expect(permissionSettingsUrl('darwin', 'accessibility')).toBe(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'
    )
    expect(permissionSettingsUrl('darwin', 'inputMonitoring')).toBe(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent'
    )
    expect(permissionSettingsUrl('darwin', 'automation')).toBe(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_Automation'
    )
  })

  it('G10: Windows has no per-app page for these three (no consent exists there), so it opens nothing', () => {
    for (const kind of ['accessibility', 'inputMonitoring', 'automation']) {
      expect(permissionSettingsUrl('win32', kind)).toBeNull()
      expect(permissionSettingsUrl('linux', kind)).toBeNull()
    }
  })

  it('any other kind or platform opens nothing (no renderer-chosen pane falls through to the microphone)', () => {
    for (const kind of [undefined, null, '', 'camera', 'Privacy_Microphone', 42, { kind: 'microphone' }]) {
      expect(permissionSettingsUrl('darwin', kind)).toBeNull()
      expect(permissionSettingsUrl('win32', kind)).toBeNull()
    }
    expect(permissionSettingsUrl('linux', 'microphone')).toBeNull()
  })
})

function refuseOpen(reason: unknown): void {
  electron.openExternal = (url: string) => {
    electron.openCalls.push(url)
    return Promise.reject(reason)
  }
}

describe('permission pane opens settle a refusal', () => {
  beforeEach(() => {
    if (typeof process.getSystemVersion !== 'function') {
      Object.defineProperty(process, 'getSystemVersion', { value: () => '14.0.0', configurable: true })
    }
    electron.openCalls = []
    electron.openExternal = (url: string) => {
      electron.openCalls.push(url)
      return Promise.resolve()
    }
    electron.handle.mockClear()
  })

  it('steps out of the way before the Mac raises its screen prompt, which offers System Settings', async () => {
    screenAsk.order = []
    withPlatform('darwin', () =>
      registerScreenPermissionIpc(() => undefined, { beforeOpenExternal: () => void screenAsk.order.push('aside') })
    )
    await lastHandler(CAPTURE_RIGHTS_IPC.ask)({}, 'screen')
    expect(screenAsk.order).toEqual(['aside', 'prompt'])
  })

  it('openPane does not surface a refused openExternal as an unhandledRejection', async () => {
    const failure = new Error('no handler')
    refuseOpen(failure)
    const reasons = await rejectionReasons(() => {
      const helper = withPlatform('linux', () =>
        registerPermissionHelperIpc({
          assertMainWindow: () => undefined,
          paneUrl: () => MIC_PANE,
          relaunch: () => undefined
        })
      )
      helper.open('microphone')
    })
    expect(electron.openCalls).toEqual([MIC_PANE])
    expect(reasons).toEqual([])
  })

  it('openPane settles a refusal whose reason is not an Error', async () => {
    refuseOpen('refused')
    const reasons = await rejectionReasons(() => {
      const helper = withPlatform('linux', () =>
        registerPermissionHelperIpc({
          assertMainWindow: () => undefined,
          paneUrl: () => MIC_PANE,
          relaunch: () => undefined
        })
      )
      helper.open('microphone')
    })
    expect(electron.openCalls).toEqual([MIC_PANE])
    expect(reasons).toEqual([])
  })

  it('two refused pane opens in a row do not become unhandledRejections', async () => {
    const failure = new Error('no handler')
    refuseOpen(failure)
    const reasons = await rejectionReasons(() => {
      const helper = withPlatform('linux', () =>
        registerPermissionHelperIpc({
          assertMainWindow: () => undefined,
          paneUrl: () => MIC_PANE,
          relaunch: () => undefined
        })
      )
      helper.open('microphone')
      helper.open('microphone')
    })
    expect(electron.openCalls).toEqual([MIC_PANE, MIC_PANE])
    expect(reasons).toEqual([])
  })

  it('a refused macOS privacy pane open does not become an unhandledRejection', async () => {
    const failure = new Error('no handler')
    refuseOpen(failure)
    registerScreenPermissionIpc(() => undefined)
    const reasons = await rejectionReasons(() => {
      withPlatform('darwin', () => lastHandler(IPC.permissionsOpenSettings)({}, 'microphone'))
    })
    expect(electron.openCalls).toEqual([MIC_PANE])
    expect(reasons).toEqual([])
  })

  it('a refused Windows graphics-capture page does not become an unhandledRejection', async () => {
    const failure = new Error('no handler')
    refuseOpen(failure)
    registerScreenPermissionIpc(() => undefined)
    const reasons = await rejectionReasons(() => {
      withPlatform('win32', () => lastHandler(IPC.permissionsOpenSettings)({}, 'screenRecording'))
    })
    expect(electron.openCalls).toEqual([WIN_GRAPHICS])
    expect(reasons).toEqual([])
  })

  it('a pane open that rejects on a later turn does not become an unhandledRejection', async () => {
    const failure = new Error('no handler')
    electron.openExternal = (url: string) => {
      electron.openCalls.push(url)
      return Promise.resolve().then(() => Promise.reject(failure))
    }
    const reasons = await rejectionReasons(() => {
      const helper = withPlatform('linux', () =>
        registerPermissionHelperIpc({
          assertMainWindow: () => undefined,
          paneUrl: () => MIC_PANE,
          relaunch: () => undefined
        })
      )
      helper.open('microphone')
    })
    expect(electron.openCalls).toEqual([MIC_PANE])
    expect(reasons).toEqual([])
  })
})
