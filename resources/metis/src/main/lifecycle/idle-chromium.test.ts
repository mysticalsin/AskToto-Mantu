import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SuspensionBlocker } from './overlay-suspension-hold'
import { bindOverlayShownState, type OverlayVisibilityWindow } from './overlay-visibility'

/**
 * Hidden or minimized overlay pages may throttle. A shown page does not.
 * A key, click, or wheel lifts the throttle. A pointer move does not.
 * METIS_PERF_CHROMIUM_IDLE_OFF=1 restores the old always-off throttle. Exact `1` only.
 */

function fakeOverlay(visible = true) {
  const throttles: boolean[] = []
  const contents = new EventEmitter() as EventEmitter & {
    isDestroyed(): boolean
    setBackgroundThrottling(allowed: boolean): void
    send(): void
  }
  let contentsDestroyed = false
  contents.isDestroyed = () => contentsDestroyed
  contents.setBackgroundThrottling = (allowed) => {
    throttles.push(allowed)
  }
  contents.send = () => undefined
  const win = new EventEmitter() as EventEmitter & OverlayVisibilityWindow
  let shown = visible
  let minimized = false
  let destroyed = false
  win.webContents = contents
  win.isDestroyed = () => destroyed
  win.isVisible = () => shown && !destroyed
  win.isMinimized = () => minimized
  const show = (): void => {
    shown = true
    minimized = false
    win.emit('show')
  }
  const hide = (): void => {
    shown = false
    win.emit('hide')
  }
  const minimize = (): void => {
    minimized = true
    win.emit('minimize')
  }
  const close = (): void => {
    destroyed = true
    contentsDestroyed = true
    shown = false
  }
  return { win, contents, throttles, show, hide, minimize, close }
}

const blocker: SuspensionBlocker = {
  start: () => 1,
  stop: () => true,
  isStarted: () => false
}

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('overlay chromium throttle', () => {
  it('throttles a hidden or minimized overlay and leaves a shown one live', () => {
    const overlay = fakeOverlay(true)
    bindOverlayShownState(overlay.win, blocker)
    expect(overlay.throttles.at(-1)).toBe(false)
    overlay.hide()
    expect(overlay.throttles.at(-1)).toBe(true)
    overlay.show()
    expect(overlay.throttles.at(-1)).toBe(false)
    overlay.minimize()
    expect(overlay.throttles.at(-1)).toBe(true)
  })

  it('lifts on key, click, and wheel, and ignores pointer moves, key-up, and empty input', () => {
    const overlay = fakeOverlay(true)
    bindOverlayShownState(overlay.win, blocker)
    overlay.hide()
    const before = overlay.throttles.length
    overlay.contents.emit('before-input-event', {}, { type: 'mouseMove' })
    overlay.contents.emit('before-input-event', {}, { type: '' })
    overlay.contents.emit('before-input-event', {}, {})
    overlay.contents.emit('before-input-event', {}, { type: 'keyUp' })
    expect(overlay.throttles.length).toBe(before)
    expect(overlay.throttles.at(-1)).toBe(true)
    for (const type of ['keyDown', 'mouseDown', 'mouseWheel']) {
      overlay.hide()
      overlay.contents.emit('before-input-event', {}, { type })
      expect(overlay.throttles.at(-1)).toBe(false)
    }
    overlay.win.emit('hide')
    expect(overlay.throttles.at(-1)).toBe(true)
  })

  it('stays unthrottled when the kill switch is exactly 1, including while hidden', () => {
    vi.stubEnv('METIS_PERF_CHROMIUM_IDLE_OFF', '1')
    const overlay = fakeOverlay(true)
    bindOverlayShownState(overlay.win, blocker)
    overlay.hide()
    overlay.minimize()
    expect(overlay.throttles.length).toBeGreaterThan(0)
    expect(overlay.throttles.every((allowed) => allowed === false)).toBe(true)
  })

  it('still throttles when the kill switch is any other value', () => {
    for (const value of ['', '0', 'true', 'yes', ' 1']) {
      vi.stubEnv('METIS_PERF_CHROMIUM_IDLE_OFF', value)
      const overlay = fakeOverlay(true)
      bindOverlayShownState(overlay.win, blocker)
      overlay.hide()
      expect(overlay.throttles.at(-1)).toBe(true)
    }
  })

  it('does not throw after the window or the renderer is gone', () => {
    const overlay = fakeOverlay(true)
    bindOverlayShownState(overlay.win, blocker)
    overlay.hide()
    expect(overlay.throttles.at(-1)).toBe(true)
    const recorded = overlay.throttles.length
    overlay.close()
    expect(() => overlay.contents.emit('before-input-event', {}, { type: 'keyDown' })).not.toThrow()
    expect(() => overlay.win.emit('hide')).not.toThrow()
    expect(overlay.throttles.length).toBe(recorded)
  })
})
