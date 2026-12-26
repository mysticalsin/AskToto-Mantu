import { describe, expect, it, vi } from 'vitest'
import { IPC } from '@shared/ipc'
import { registerWindowControlsIpc } from './window-controls-ipc'

// Owner 2026-11-19: first run needs a way out (Minimize, Quit). Minimize is sender-checked and only minimizes.
describe('registerWindowControlsIpc', () => {
  function setup(
    win: { isDestroyed: () => boolean; isMinimizable: () => boolean; minimize: () => void } | null,
    gate = () => {}
  ) {
    let handler: ((e: unknown) => void) | undefined
    registerWindowControlsIpc({
      ipcMain: {
        handle: vi.fn((ch: string, fn: typeof handler) => ch === IPC.windowMinimizeOs && (handler = fn))
      } as never,
      assertMainWindow: gate as never,
      getWindow: () => win
    })
    return handler!
  }

  it('minimizes the main window', () => {
    const minimize = vi.fn()
    setup({ isDestroyed: () => false, isMinimizable: () => true, minimize })({})
    expect(minimize).toHaveBeenCalledTimes(1)
  })

  it('does nothing for a window that cannot be minimized, or none', () => {
    const minimize = vi.fn()
    setup({ isDestroyed: () => false, isMinimizable: () => false, minimize })({})
    setup({ isDestroyed: () => true, isMinimizable: () => true, minimize })({})
    expect(() => setup(null)({})).not.toThrow()
    expect(minimize).not.toHaveBeenCalled()
  })

  it('refuses a sender outside the main window before acting', () => {
    const minimize = vi.fn()
    const handler = setup({ isDestroyed: () => false, isMinimizable: () => true, minimize }, () => {
      throw new Error('not the main window')
    })
    expect(() => handler({})).toThrow('not the main window')
    expect(minimize).not.toHaveBeenCalled()
  })

  it('on macOS lowers alwaysOnTop before minimizing and re-applies onRestore on restore', () => {
    const order: string[] = []
    let restoreCb: (() => void) | null = null
    const win = {
      isDestroyed: () => false,
      isMinimizable: () => true,
      setAlwaysOnTop: vi.fn((flag: boolean) => order.push(`top:${flag}`)),
      once: vi.fn((ev: string, cb: () => void) => {
        if (ev === 'restore') restoreCb = cb
      }),
      minimize: vi.fn(() => order.push('minimize'))
    }
    const onRestore = vi.fn(() => order.push('restored'))
    let handler: ((e: unknown) => void) | undefined
    registerWindowControlsIpc({
      ipcMain: {
        handle: vi.fn((ch: string, fn: typeof handler) => ch === IPC.windowMinimizeOs && (handler = fn))
      } as never,
      assertMainWindow: (() => {}) as never,
      getWindow: () => win as never,
      platform: 'darwin',
      onRestore
    })
    handler!({})
    expect(order).toEqual(['top:false', 'minimize'])
    expect(restoreCb).not.toBeNull()
    restoreCb!()
    expect(onRestore).toHaveBeenCalledWith(win)
    expect(order).toEqual(['top:false', 'minimize', 'restored'])
  })

  it('toggles and reads onboarding windowed state behind assertMainWindow', () => {
    const handlers = new Map<string, (e: unknown) => unknown>()
    let state = false
    registerWindowControlsIpc({
      ipcMain: {
        handle: vi.fn((ch: string, fn: (e: unknown) => unknown) => {
          handlers.set(ch, fn)
        })
      } as never,
      assertMainWindow: (() => {}) as never,
      getWindow: () => null,
      toggleOnboardingWindowed: () => {
        state = !state
        return { windowed: state }
      },
      getOnboardingWindowed: () => ({ windowed: state })
    })
    const get = handlers.get('window:getOnboardingWindowed')!
    const toggle = handlers.get('window:toggleOnboardingWindowed')!
    expect(get({})).toEqual({ windowed: false })
    expect(toggle({})).toEqual({ windowed: true })
    expect(get({})).toEqual({ windowed: true })
    expect(toggle({})).toEqual({ windowed: false })
  })
})
