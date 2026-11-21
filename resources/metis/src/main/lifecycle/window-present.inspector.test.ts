import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { DATA_STORES } from '@shared/data-store-inventory'
import { presentOverlayWindow, type PresentableWindow, type PresentContext } from './window-present'

const indexSrc = readFileSync(join(__dirname, '../index.ts'), 'utf8')
const presentSrc = readFileSync(join(__dirname, 'window-present.ts'), 'utf8')
const quitSrc = readFileSync(join(__dirname, 'app-quit-lifecycle.ts'), 'utf8')
const preloadSrc = readFileSync(join(__dirname, '../../preload/index.ts'), 'utf8')

function context(osOnScreen: boolean): PresentContext & { osOnScreen: boolean } {
  return {
    platform: 'darwin',
    userData: mkdtempSync(join(tmpdir(), 'metis-vis-')),
    contentProtected: true,
    now: () => 0,
    osOnScreen,
    screen: {
      getCursorScreenPoint: () => ({ x: 10, y: 10 }),
      getDisplayNearestPoint: () => ({ bounds: { x: 0, y: 0, width: 1800, height: 1169 } })
    }
  }
}

function hiddenFullScreen(): PresentableWindow & {
  pin: ReturnType<typeof vi.fn>
  protection: ReturnType<typeof vi.fn>
  show: () => void
} {
  let shown = false
  let onShow: (() => void) | undefined
  const pin = vi.fn()
  const protection = vi.fn()
  const win = {
    pin,
    protection,
    isVisible: () => shown,
    isMinimized: () => false,
    getOpacity: () => 1,
    getBounds: () => ({ x: 0, y: 0, width: 1800, height: 1169 }),
    setAlwaysOnTop: vi.fn(),
    setVisibleOnAllWorkspaces: pin,
    setContentProtection: protection,
    once: (_event: 'show', listener: () => void) => {
      onShow = listener
    },
    show: () => {
      shown = true
      onShow?.()
    }
  }
  return win
}

function readProbe(userData: string) {
  return JSON.parse(readFileSync(join(userData, 'logs', 'window-visibility.json'), 'utf8')) as {
    bounds: { x: number; y: number; width: number; height: number }
  }
}

describe('inspector loop 2 window present', () => {
  it('does not pin a hidden window until it is shown', () => {
    const win = hiddenFullScreen()
    presentOverlayWindow(win, context(false))
    expect(win.pin).not.toHaveBeenCalled()
    win.show()
    expect(win.pin).toHaveBeenCalledTimes(1)
  })

  it('does not publish a hidden 1800x1169 window as on the current Space', () => {
    const win = hiddenFullScreen()
    const ctx = context(false)
    const probe = presentOverlayWindow(win, ctx)
    expect(probe?.isVisible).toBe(false)
    expect(probe?.onCurrentSpace).toBe(false)
    expect(probe?.userVisible).toBe(false)
    expect(Object.keys(readProbe(ctx.userData))).toEqual(['bounds'])
  })

  it('treats Electron isVisible as not enough when the OS says the window is off this Space', () => {
    const win = hiddenFullScreen()
    win.show()
    const ctx = context(false)
    const probe = presentOverlayWindow(win, ctx)
    expect(probe?.isVisible).toBe(true)
    expect(probe?.onCurrentSpace).toBe(false)
    expect(probe?.userVisible).toBe(false)
    expect(Object.keys(readProbe(ctx.userData))).toEqual(['bounds'])
  })

  it('treats a minimized window as not user-visible', () => {
    const win = hiddenFullScreen()
    win.isMinimized = () => true
    win.show()
    const ctx = context(true)
    const probe = presentOverlayWindow(win, ctx)
    expect(probe?.userVisible).toBe(false)
    expect(Object.keys(readProbe(ctx.userData))).toEqual(['bounds'])
  })

  it('keeps the content-protection decision on the window', () => {
    const win = hiddenFullScreen()
    win.show()
    presentOverlayWindow(win, context(true))
    expect(win.protection).toHaveBeenCalledWith(true)
  })

  it('calls the wait-until-shown pin helper', () => {
    expect(presentSrc).toMatch(/pinWindowOnAllWorkspaces\(/)
  })

  it('restores the screen-saver level on the overlay helper in index', () => {
    const helper = indexSrc.slice(indexSrc.indexOf('function applyOverlayAlwaysOnTop'), indexSrc.indexOf('function createWindow'))
    expect(helper).toMatch(/w\.setAlwaysOnTop\(true, 'screen-saver'\)/)
  })

  it('lists window-visibility.json in the data-rights inventory and erasure', () => {
    const entry = DATA_STORES.find((row) => row.names?.includes('window-visibility.json'))
    expect(entry?.erase).toBe('delete')
    expect(entry?.paths).toContain('logs/window-visibility.json')
  })

  it('uses a 2000 ms flush ceiling and a 3000 ms quit deadline', () => {
    expect(quitSrc).toMatch(/QUIT_FLUSH_CEILING_MS = 2_000/)
    expect(quitSrc).toMatch(/QUIT_DEADLINE_MS = 3_000/)
    expect(quitSrc).toMatch(/app\.exit\(/)
  })

  it('keeps preload/index.ts at or under 795 lines', () => {
    expect(preloadSrc.split('\n').length - 1).toBeLessThanOrEqual(795)
  })
})
