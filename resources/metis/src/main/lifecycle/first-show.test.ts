import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  FIRST_SHOW_FALLBACK_MS,
  isBootFirstShowDeferred,
  navigateWindow,
  scheduleCurrentFirstShow,
  scheduleFirstShow,
  withBootFirstShowDeferred,
  type FirstShowWindow
} from './first-show'

function fakeWindow(opts: { destroyed?: boolean } = {}): EventEmitter & FirstShowWindow {
  const win = new EventEmitter() as EventEmitter & FirstShowWindow
  win.isDestroyed = () => opts.destroyed ?? false
  return win
}

// F11: a window is shown on 'ready-to-show', or after this fallback, never in the constructing task or the next one.
beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())
const nextTask = async (): Promise<void> => void (await vi.advanceTimersByTimeAsync(0))
const flush = async (): Promise<void> => void (await vi.advanceTimersByTimeAsync(FIRST_SHOW_FALLBACK_MS + 1))

describe('scheduleFirstShow (M2-0031)', () => {
  it('shows only after the fallback, never in the constructing task or the next', async () => {
    const win = fakeWindow()
    const show = vi.fn()
    scheduleFirstShow(win, show)
    expect(show).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(0)
    expect(show).not.toHaveBeenCalled()
    await flush()
    expect(show).toHaveBeenCalledTimes(1)
  })

  it('shows at ready-to-show when that comes first, and only once', async () => {
    const win = fakeWindow()
    const show = vi.fn()
    scheduleFirstShow(win, show)
    win.emit('ready-to-show')
    expect(show).toHaveBeenCalledTimes(1)
    await flush()
    win.emit('ready-to-show')
    expect(show).toHaveBeenCalledTimes(1)
    expect(win.listenerCount('ready-to-show')).toBe(0)
  })

  it('releases its ready-to-show listener after the fallback show', async () => {
    const win = fakeWindow()
    scheduleFirstShow(win, vi.fn())
    await flush()
    expect(win.listenerCount('ready-to-show')).toBe(0)
  })

  it('does not show a window destroyed before its turn', async () => {
    const show = vi.fn()
    scheduleFirstShow(fakeWindow({ destroyed: true }), show)
    await flush()
    expect(show).not.toHaveBeenCalled()
  })
})

describe('boot first-show deferral (M2-0031)', () => {
  it('is on only while withBootFirstShowDeferred runs, including after a throwing create', () => {
    expect(isBootFirstShowDeferred()).toBe(false)
    let seen: boolean | null = null
    withBootFirstShowDeferred(() => {
      seen = isBootFirstShowDeferred()
    })
    expect(seen).toBe(true)
    expect(isBootFirstShowDeferred()).toBe(false)
    expect(() =>
      withBootFirstShowDeferred(() => {
        throw new Error('construct failed')
      })
    ).toThrow('construct failed')
    expect(isBootFirstShowDeferred()).toBe(false)
  })

  it('shows the window in the next task, not the constructing one, while it is still the current window', async () => {
    const win = fakeWindow()
    const show = vi.fn()
    scheduleCurrentFirstShow(win, () => win, show)
    expect(show).not.toHaveBeenCalled()
    await nextTask()
    expect(show).toHaveBeenCalledWith(win)
    expect(win.listenerCount('ready-to-show')).toBe(0)
  })

  it('settles the bounds, then shows, in the next task without waiting for ready-to-show', async () => {
    const win = fakeWindow()
    const order: string[] = []
    scheduleCurrentFirstShow(
      win,
      () => win,
      () => order.push('show'),
      () => order.push('bounds')
    )
    expect(order).toEqual([])
    await nextTask()
    expect(order).toEqual(['bounds', 'show'])
    win.emit('ready-to-show')
    await flush()
    expect(order).toEqual(['bounds', 'show'])
  })

  it('does not settle bounds for a window that was replaced before its turn', async () => {
    const win = fakeWindow()
    const settle = vi.fn()
    scheduleCurrentFirstShow(win, () => fakeWindow(), vi.fn(), settle)
    await nextTask()
    expect(settle).not.toHaveBeenCalled()
  })

  it('skips a window replaced before its first show, and swallows a throwing show', async () => {
    const replaced = fakeWindow()
    const show = vi.fn()
    scheduleCurrentFirstShow(replaced, () => fakeWindow(), show)
    const headless = fakeWindow()
    scheduleCurrentFirstShow(
      headless,
      () => headless,
      () => {
        throw new Error('headless')
      }
    )
    await nextTask()
    expect(show).not.toHaveBeenCalled()
  })
})

describe('navigateWindow (M2-0516)', () => {
  it('navigates the boot window in its own task: after the constructing one, before the first show', async () => {
    const win = fakeWindow()
    const order: string[] = []
    navigateWindow(
      true,
      win,
      () => win,
      (navigated) => order.push(navigated === win ? 'navigate' : 'wrong window'),
      () => order.push('fail')
    )
    scheduleCurrentFirstShow(
      win,
      () => win,
      () => order.push('show')
    )
    expect(order).toEqual([])
    await nextTask()
    expect(order).toEqual(['navigate', 'show'])
  })

  it('navigates every other caller synchronously, in the constructing task, and lets its throw escape', () => {
    const win = fakeWindow()
    const navigate = vi.fn()
    navigateWindow(false, win, () => null, navigate, vi.fn())
    expect(navigate).toHaveBeenCalledExactlyOnceWith(win)
    expect(() =>
      navigateWindow(
        false,
        win,
        () => win,
        () => {
          throw new Error('no url')
        },
        vi.fn()
      )
    ).toThrow('no url')
  })

  it('skips a boot window replaced or destroyed before its turn', async () => {
    const navigate = vi.fn()
    const fail = vi.fn()
    navigateWindow(true, fakeWindow(), () => fakeWindow(), navigate, fail)
    const destroyed = fakeWindow({ destroyed: true })
    navigateWindow(true, destroyed, () => destroyed, navigate, fail)
    await flush()
    expect(navigate).not.toHaveBeenCalled()
    expect(fail).not.toHaveBeenCalled()
  })

  it("hands a deferred navigation's throw to fail instead of escaping its task", async () => {
    const win = fakeWindow()
    const error = new Error('load refused')
    const fail = vi.fn()
    navigateWindow(
      true,
      win,
      () => win,
      () => {
        throw error
      },
      fail
    )
    await flush()
    expect(fail).toHaveBeenCalledExactlyOnceWith(error)
  })
})
