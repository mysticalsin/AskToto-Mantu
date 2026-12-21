import { beforeEach, describe, expect, it, vi } from 'vitest'

type RequestHandler = (webContents: unknown, permission: string, callback: (granted: boolean) => void) => void
type CheckHandler = (webContents: unknown, permission: string, origin: string) => boolean

const state = vi.hoisted(() => ({
  order: [] as string[],
  partitions: new Map<string, { request?: RequestHandler; check?: CheckHandler }>()
}))

class FakeWin {
  webContents = {
    on: vi.fn(),
    setWindowOpenHandler: vi.fn(),
    loadURL: vi.fn(() => Promise.resolve()),
    loadFile: vi.fn(() => Promise.resolve()),
    getURL: () => '',
    isDestroyed: () => false,
    send: vi.fn()
  }
  constructor() {
    state.order.push('window')
  }
  on = vi.fn()
  once = vi.fn()
  removeListener = vi.fn()
  isDestroyed = () => false
  destroy = vi.fn()
  show = vi.fn()
  focus = vi.fn()
  isVisible = () => false
  isFocused = () => false
  setContentProtection = vi.fn()
  setAlwaysOnTop = vi.fn()
  setTitle = vi.fn()
  setSkipTaskbar = vi.fn()
}

vi.mock('electron', () => ({
  get BrowserWindow() {
    return FakeWin
  },
  session: {
    fromPartition: (partition: string) => {
      state.order.push(`session:${partition}`)
      const entry = state.partitions.get(partition) ?? {}
      state.partitions.set(partition, entry)
      return {
        setPermissionRequestHandler: vi.fn((fn: RequestHandler) => {
          entry.request = fn
        }),
        setPermissionCheckHandler: vi.fn((fn: CheckHandler) => {
          entry.check = fn
        })
      }
    }
  }
}))
vi.mock('../dev-env', () => ({ devToolsEnabled: () => false }))
vi.mock('../overlay-workspace-pinning', () => ({ pinWindowOnAllWorkspaces: vi.fn() }))

import { openArtifactPreviewWindow } from './artifact-preview-window'
import { createConnectorConfirmWindow } from './connector-confirm-window'

beforeEach(() => {
  state.order.length = 0
  state.partitions.clear()
})

describe('custom partition window permission handlers', () => {
  it('installs deny-all permission request and check handlers for artifact-preview before window creation', () => {
    openArtifactPreviewWindow({ title: 'Preview', html: '<p>safe</p>' })

    expect(state.order.slice(0, 2)).toEqual(['session:artifact-preview', 'window'])
    const entry = state.partitions.get('artifact-preview')
    expect(entry?.request).toBeDefined()
    expect(entry?.check).toBeDefined()

    for (const permission of ['media', 'notifications', 'clipboard-read', 'geolocation']) {
      const callback = vi.fn()
      entry!.request!({}, permission, callback)
      expect(callback).toHaveBeenCalledWith(false)
      expect(entry!.check!({}, permission, 'https://example.com')).toBe(false)
    }
  })

  it('installs deny-all permission request and check handlers for connector-confirm before window creation', () => {
    createConnectorConfirmWindow({
      preload: '/tmp/confirm-preload.js',
      devUrl: null,
      file: '/tmp/confirm.html',
      contentProtection: true
    })

    expect(state.order.slice(0, 2)).toEqual(['session:connector-confirm', 'window'])
    const entry = state.partitions.get('connector-confirm')
    expect(entry?.request).toBeDefined()
    expect(entry?.check).toBeDefined()

    for (const permission of ['media', 'notifications', 'clipboard-read', 'geolocation']) {
      const callback = vi.fn()
      entry!.request!({}, permission, callback)
      expect(callback).toHaveBeenCalledWith(false)
      expect(entry!.check!({}, permission, 'https://example.com')).toBe(false)
    }
  })
})
