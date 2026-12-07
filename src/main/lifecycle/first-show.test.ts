import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  EXCLUSIVE_SETTLE_BUDGET_MS,
  EXCLUSIVE_SETTLE_HOLD_MS,
  EXCLUSIVE_SETTLE_MIN_MS,
  FIRST_SHOW_FALLBACK_MS,
  EXCLUSIVE_POSTER_MIN_LUMA,
  EXCLUSIVE_POSTER_READY,
  bitmapLuma,
  exclusiveFirstFrameOpacity,
  isBootFirstShowDeferred,
  navigateWindow,
  presentExclusiveOnboarding,
  scheduleCurrentFirstShow,
  scheduleFirstShow,
  withBootFirstShowDeferred,
  type FirstShowWindow,
  type StageRect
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

const STAGE: StageRect = { x: 0, y: 0, width: 1800, height: 1169 }
const INSET: StageRect = { x: 17, y: 11, width: 1766, height: 1147 }

function stageWindow(bounds: StageRect = { ...STAGE }): {
  opacity: number[]
  bounds: StageRect
  isDestroyed: () => boolean
  destroy: () => void
  setOpacity: (opacity: number) => void
  getBounds: () => StageRect
  webContents?: {
    executeJavaScript: (code: string, userGesture?: boolean) => Promise<unknown>
    capturePage?: () => Promise<{ toBitmap?: () => Uint8Array }>
  }
} {
  let destroyed = false
  const opacity: number[] = []
  const box = { ...bounds }
  return {
    opacity,
    bounds: box,
    isDestroyed: () => destroyed,
    destroy: () => {
      destroyed = true
    },
    setOpacity: (opacityValue) => opacity.push(opacityValue),
    getBounds: () => ({ ...box })
  }
}

function clocked(bounds: StageRect = { ...STAGE }): {
  win: ReturnType<typeof stageWindow>
  now: number
  queued: Array<() => void>
  run: () => void
  present: (
    show?: () => void,
    repair?: () => StageRect,
    budgetMs?: number,
    minMs?: number,
    holdMs?: number
  ) => void
} {
  const win = stageWindow(bounds)
  const queued: Array<() => void> = []
  const state: {
    now: number
    win: ReturnType<typeof stageWindow>
    queued: Array<() => void>
    run: () => void
    present: (
      show?: () => void,
      repair?: () => StageRect,
      budgetMs?: number,
      minMs?: number,
      holdMs?: number
    ) => void
  } = {
    now: 0,
    win,
    queued,
    run: () => queued.shift()?.(),
    present: () => {}
  }
  state.present = (
    show = () => {},
    repair = () => STAGE,
    budgetMs?: number,
    minMs?: number,
    holdMs?: number
  ) => {
    presentExclusiveOnboarding(
      win,
      show,
      repair,
      (fn) => queued.push(fn),
      () => state.now,
      budgetMs,
      minMs,
      holdMs
    )
  }
  return state
}

describe('presentExclusiveOnboarding', () => {
  it('shows immediately while the window is still transparent', () => {
    const run = clocked()
    const show = vi.fn()
    run.present(show)
    expect(show).toHaveBeenCalledTimes(1)
    expect(run.win.opacity).toEqual([0])
    expect(exclusiveFirstFrameOpacity(run.win)).toBe(0)
  })

  it('does not treat two fast matching frames as settled before the clamp window', () => {
    const run = clocked()
    run.present()
    run.run()
    run.now = EXCLUSIVE_SETTLE_HOLD_MS
    run.run()
    expect(run.win.opacity).toEqual([0])
    run.now = EXCLUSIVE_SETTLE_MIN_MS - 1
    run.run()
    expect(run.win.opacity).toEqual([0])
    run.now = EXCLUSIVE_SETTLE_MIN_MS
    run.run()
    expect(run.win.opacity).toEqual([0, 1])
    expect(exclusiveFirstFrameOpacity(run.win)).toBe(1)
  })

  it('stays transparent through a late one-pixel nudge, then reveals once the exact rect holds', () => {
    const overshoot: StageRect = { x: -1, y: -1, width: 1802, height: 1171 }
    const run = clocked()
    run.present(
      () => {},
      () => {
        if (run.win.bounds.x !== STAGE.x || run.win.bounds.width !== STAGE.width) Object.assign(run.win.bounds, STAGE)
        return STAGE
      }
    )
    run.run()
    run.now = 240
    run.run()
    expect(run.win.opacity).toEqual([0])
    Object.assign(run.win.bounds, overshoot)
    run.now = 261
    run.run()
    expect(run.win.opacity).toEqual([0])
    expect(run.win.bounds).toEqual(STAGE)
    const heldAt = 261 + 16
    run.now = heldAt
    run.run()
    expect(run.win.opacity).toEqual([0])
    run.now = heldAt + EXCLUSIVE_SETTLE_HOLD_MS
    run.run()
    expect(run.win.opacity).toEqual([0, 1])
  })

  it('reveals after a repaired inset has held, without waiting out the no-clamp minimum', () => {
    const run = clocked(INSET)
    run.present(
      () => {},
      () => {
        Object.assign(run.win.bounds, STAGE)
        return STAGE
      }
    )
    run.run()
    expect(run.win.opacity).toEqual([0])
    run.now = 16
    run.run()
    expect(run.win.opacity).toEqual([0])
    run.now = 16 + EXCLUSIVE_SETTLE_HOLD_MS
    run.run()
    expect(run.win.bounds).toEqual(STAGE)
    expect(run.win.opacity).toEqual([0, 1])
    expect(run.now).toBeLessThan(EXCLUSIVE_SETTLE_MIN_MS)
  })

  it('stays transparent inside the budget and reveals on the budget millisecond', () => {
    const run = clocked({ x: -1, y: -1, width: 1802, height: 1171 })
    run.present(() => {}, () => STAGE)
    run.now = EXCLUSIVE_SETTLE_BUDGET_MS - 1
    run.run()
    expect(run.win.opacity).toEqual([0])
    run.now = EXCLUSIVE_SETTLE_BUDGET_MS
    run.run()
    expect(run.win.opacity).toEqual([0, 1])
  })

  it('reveals when repair throws twice, instead of staying invisible', () => {
    const run = clocked()
    run.present(
      () => {},
      () => {
        throw new Error('display gone')
      }
    )
    run.run()
    expect(run.win.opacity).toEqual([0])
    run.run()
    expect(run.win.opacity).toEqual([0, 1])
  })

  it('keeps settling after one thrown repair when the next read is a real rect', () => {
    const run = clocked(INSET)
    let calls = 0
    run.present(
      () => {},
      () => {
        calls += 1
        if (calls === 1) throw new Error('display gone')
        Object.assign(run.win.bounds, STAGE)
        return STAGE
      }
    )
    run.run()
    expect(run.win.opacity).toEqual([0])
    run.now = 16
    run.run()
    expect(run.win.opacity).toEqual([0])
    run.now = 32
    run.run()
    run.now = 32 + EXCLUSIVE_SETTLE_HOLD_MS
    run.run()
    expect(run.win.opacity).toEqual([0, 1])
  })

  it('reveals at the budget when the stage is empty or not finite', () => {
    const run = clocked({ x: 0, y: 0, width: 0, height: 0 })
    run.present(() => {}, () => ({ x: Number.NaN, y: 0, width: 1800, height: 1169 }))
    run.now = EXCLUSIVE_SETTLE_BUDGET_MS
    run.run()
    expect(run.win.opacity).toEqual([0, 1])
  })

  it('does not raise opacity when shown again while the first frame is still held', () => {
    const run = clocked(INSET)
    run.present()
    const show = vi.fn()
    run.present(show)
    expect(show).toHaveBeenCalledTimes(1)
    expect(run.win.opacity.every((value) => value === 0)).toBe(true)
    expect(run.queued).toHaveLength(1)
  })

  it('does not hide a window it has already presented', () => {
    const run = clocked()
    run.present()
    run.run()
    run.now = EXCLUSIVE_SETTLE_MIN_MS
    run.run()
    expect(run.win.opacity.at(-1)).toBe(1)
    run.win.opacity.length = 0
    const show = vi.fn()
    run.present(show)
    expect(show).toHaveBeenCalledTimes(1)
    expect(run.win.opacity).toEqual([1])
    expect(run.queued).toHaveLength(0)
  })

  it('does nothing when the window is already destroyed', () => {
    const run = clocked()
    run.win.destroy()
    const show = vi.fn()
    run.present(show, () => {
      throw new Error('scheduled')
    })
    expect(show).not.toHaveBeenCalled()
    expect(run.win.opacity).toEqual([])
    expect(run.queued).toHaveLength(0)
  })

  it('does not reveal a window destroyed while it was being shown', () => {
    const run = clocked()
    run.present(() => run.win.destroy())
    expect(run.queued).toHaveLength(0)
    expect(run.win.opacity).toEqual([0])
    expect(exclusiveFirstFrameOpacity(run.win)).toBe(0)
  })

  it('stops when the window is destroyed before the next frame', () => {
    const run = clocked(INSET)
    run.present()
    run.win.destroy()
    run.run()
    expect(run.win.opacity).toEqual([0])
    expect(run.queued).toHaveLength(0)
  })

  it('still settles when show throws', () => {
    const run = clocked()
    run.present(() => {
      throw new Error('headless')
    })
    expect(run.win.opacity).toEqual([0])
    expect(run.queued).toHaveLength(1)
    run.run()
    run.now = EXCLUSIVE_SETTLE_MIN_MS
    run.run()
    expect(run.win.opacity).toEqual([0, 1])
  })

  async function drain(): Promise<void> {
    for (let i = 0; i < 8; i += 1) await Promise.resolve()
  }

  it('stays transparent after the rect has held until the hero poster has decoded', async () => {
    const run = clocked()
    let poster = false
    run.win.webContents = { executeJavaScript: () => Promise.resolve(poster) }
    run.present()
    run.run()
    await drain()
    run.now = EXCLUSIVE_SETTLE_MIN_MS
    run.run()
    await drain()
    run.run()
    expect(run.win.opacity).toEqual([0])
    poster = true
    run.run()
    await drain()
    run.run()
    expect(run.win.opacity).toEqual([0, 1])
  })

  it('reveals on the budget when the poster never decodes', async () => {
    const run = clocked()
    run.win.webContents = { executeJavaScript: () => Promise.resolve(false) }
    run.present()
    run.run()
    await drain()
    run.now = EXCLUSIVE_SETTLE_MIN_MS
    run.run()
    await drain()
    run.run()
    expect(run.win.opacity).toEqual([0])
    run.now = EXCLUSIVE_SETTLE_BUDGET_MS
    run.run()
    expect(run.win.opacity).toEqual([0, 1])
  })

  it('does not reveal early when the poster probe throws, and still reveals on the budget', async () => {
    const run = clocked()
    run.win.webContents = {
      executeJavaScript: () => Promise.reject(new Error('page not ready'))
    }
    run.present()
    run.run()
    await drain()
    run.now = EXCLUSIVE_SETTLE_MIN_MS
    run.run()
    await drain()
    run.run()
    expect(run.win.opacity).toEqual([0])
    run.now = EXCLUSIVE_SETTLE_BUDGET_MS
    run.run()
    expect(run.win.opacity).toEqual([0, 1])
  })

  it('does not reveal a decoded poster while the captured frame is still the bare shell', async () => {
    const run = clocked()
    let luma = 12
    run.win.webContents = {
      executeJavaScript: () => Promise.resolve(true),
      capturePage: async () => ({ toBitmap: () => Buffer.alloc(320, luma) })
    }
    run.present()
    run.run()
    await drain()
    run.now = EXCLUSIVE_SETTLE_MIN_MS
    run.run()
    await drain()
    run.run()
    expect(run.win.opacity).toEqual([0])
    luma = 180
    run.run()
    await drain()
    run.run()
    expect(run.win.opacity).toEqual([0, 1])
  })

  it('does not reveal when the page capture throws, and still reveals on the budget', async () => {
    const run = clocked()
    run.win.webContents = {
      executeJavaScript: () => Promise.resolve(true),
      capturePage: () => Promise.reject(new Error('capture failed'))
    }
    run.present()
    run.run()
    await drain()
    run.now = EXCLUSIVE_SETTLE_MIN_MS
    run.run()
    await drain()
    run.run()
    expect(run.win.opacity).toEqual([0])
    run.now = EXCLUSIVE_SETTLE_BUDGET_MS
    run.run()
    expect(run.win.opacity).toEqual([0, 1])
  })

  it('does not reveal when the captured bitmap is missing or too small', async () => {
    const run = clocked()
    let bitmap: Uint8Array | undefined
    run.win.webContents = {
      executeJavaScript: () => Promise.resolve(true),
      capturePage: async () => ({ toBitmap: () => bitmap as Uint8Array })
    }
    run.present()
    run.run()
    await drain()
    run.now = EXCLUSIVE_SETTLE_MIN_MS
    run.run()
    await drain()
    bitmap = Buffer.alloc(2, 255)
    run.run()
    await drain()
    run.run()
    expect(run.win.opacity).toEqual([0])
    run.now = EXCLUSIVE_SETTLE_BUDGET_MS
    run.run()
    expect(run.win.opacity).toEqual([0, 1])
  })

  it('treats a shell-dark bitmap as below the hero and a poster bitmap as above it', () => {
    expect(bitmapLuma(undefined)).toBeNull()
    expect(bitmapLuma(Buffer.alloc(0))).toBeNull()
    const shell = bitmapLuma(Buffer.alloc(320, 16))
    const hero = bitmapLuma(Buffer.alloc(320, 90))
    expect(shell).not.toBeNull()
    expect(hero).not.toBeNull()
    expect(shell as number).toBeLessThan(EXCLUSIVE_POSTER_MIN_LUMA)
    expect(hero as number).toBeGreaterThan(EXCLUSIVE_POSTER_MIN_LUMA)
  })

  it('poster probe reads the hero bed and does not wait on the mp4', () => {
    expect(EXCLUSIVE_POSTER_READY).toContain('boot-bed-img')
    expect(EXCLUSIVE_POSTER_READY).toContain('onboard-hero-poster')
    expect(EXCLUSIVE_POSTER_READY).not.toContain('mp4')
    expect(EXCLUSIVE_POSTER_READY).not.toContain('innerText')
  })

  it('unrefs the default scheduler timer on macOS and Windows', () => {
    const unref = vi.fn()
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => {
      void fn
      void ms
      return { unref, ref: () => {} } as unknown as ReturnType<typeof setTimeout>
    }) as typeof setTimeout)
    const win = stageWindow()
    presentExclusiveOnboarding(win, () => {}, () => STAGE, undefined, () => 0)
    expect(win.opacity).toEqual([0])
    expect(unref).toHaveBeenCalledTimes(1)
    vi.mocked(globalThis.setTimeout).mockRestore()
  })
})
