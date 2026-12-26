import { describe, expect, it, vi } from 'vitest'
import { createSsoOverlayHandoff, openSsoUrlInForeground, type SsoOverlayWindow } from './auth-browser-focus'

describe('SSO foreground browser handoff', () => {
  it('yields screen-saver alwaysOnTop + blurs overlay BEFORE calling openExternal with activate:true, then restores on finish', async () => {
    const order: string[] = []
    const fullBounds = { x: 0, y: 0, width: 1800, height: 1169 }
    const win: SsoOverlayWindow = {
      isDestroyed: () => false,
      getBounds: vi.fn(() => fullBounds),
      setBounds: vi.fn((b) => order.push(`bounds:${b.x},${b.y},${b.width}x${b.height}`)),
      setAlwaysOnTop: vi.fn((flag, level) => order.push(`aot:${flag}:${level ?? ''}`)),
      moveTop: vi.fn(() => order.push('moveTop')),
      blur: vi.fn(() => order.push('blur')),
      show: vi.fn(() => order.push('show')),
      focus: vi.fn(() => order.push('focus'))
    }
    const openExternal = vi.fn(async (_url: string, opts?: { activate?: boolean }) => {
      order.push(`open:${opts?.activate === true}`)
    })

    const handoff = createSsoOverlayHandoff(() => win, 1)
    try {
      await openSsoUrlInForeground('https://login.microsoftonline.com/authorize', {
        openExternal,
        beforeOpenBrowser: handoff.beforeOpenBrowser
      })
    } finally {
      handoff.restoreOverlay()
    }

    expect(order).toEqual([
      'aot:false:',
      'blur',
      'open:true',
      'aot:true:screen-saver',
      'bounds:0,0,1800x1169',
      'moveTop',
      'show',
      'focus'
    ])
    expect(openExternal).toHaveBeenCalledWith('https://login.microsoftonline.com/authorize', { activate: true })
  })

  it('does not touch the window if beforeOpenBrowser was never invoked (e.g. sign-in rejected early)', () => {
    const setAlwaysOnTop = vi.fn()
    const win: SsoOverlayWindow = {
      isDestroyed: () => false,
      setAlwaysOnTop,
      blur: vi.fn(),
      show: vi.fn(),
      focus: vi.fn()
    }
    const handoff = createSsoOverlayHandoff(() => win)
    handoff.restoreOverlay()
    expect(setAlwaysOnTop).not.toHaveBeenCalled()
  })

  it('does not re-pin an unpinned full-screen onboarding or SSO stage at screen-saver level on restore', () => {
    const order: string[] = []
    const win: SsoOverlayWindow = {
      isDestroyed: () => false,
      isAlwaysOnTop: () => false,
      setAlwaysOnTop: vi.fn((flag, level) => order.push(`aot:${flag}:${level ?? ''}`)),
      blur: vi.fn(() => order.push('blur')),
      show: vi.fn(() => order.push('show')),
      focus: vi.fn(() => order.push('focus'))
    }
    const handoff = createSsoOverlayHandoff(() => win, 0)
    handoff.beforeOpenBrowser()
    handoff.restoreOverlay()
    expect(order).toEqual(['blur', 'show', 'focus'])
  })
})
