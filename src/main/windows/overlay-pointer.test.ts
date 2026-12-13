import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import type { PassTimers } from '../infra/scheduler/bounded-passes'
import { createOverlayReconciler, type OverlayLive } from '../features/overlay-state/overlay-reconciler'
import type { DisplayInfo, Rect } from '../features/overlay-state/overlay-state'
import { readModuleSource } from '../../test-helpers/module-source'
import {
  createMoveSizeLatch,
  MOVE_SIZE_LATCH_IDLE_MS,
  overlayMouseIgnore,
  resetOverlayAir,
  type OverlayMouseIgnore
} from './overlay-pointer'

// Owner report (Windows, 125%): each drag step read the bounds and wrote them back, and the size came back
// about 1 DIP larger. Sixty steps took 880x192 to 940x248. The latch keeps the first step's size.
function readBackAt125(written: { x: number; y: number; width: number; height: number }) {
  return { x: written.x, y: written.y, width: written.width + 1, height: written.height + 1 }
}

describe('createMoveSizeLatch', () => {
  it('keeps the first step size across 60 steps when a 1.25 scale read-back grows every step', () => {
    let t = 0
    const latch = createMoveSizeLatch(() => t)
    let live = { x: 100, y: 10, width: 880, height: 192 }
    const moved: Array<typeof live> = []
    for (let step = 0; step < 60; step++) {
      t += 16
      const from = latch.hold(live)
      moved.push(from)
      live = readBackAt125({ x: from.x + 3, y: from.y + 1, width: from.width, height: from.height })
    }
    expect(moved.every((bounds) => bounds.width === 880 && bounds.height === 192)).toBe(true)
    expect(moved.at(-1)).toMatchObject({ x: 100 + 59 * 3, y: 10 + 59 })
  })

  it('releases on a 400 ms gap and on an explicit release, which is what a resize or a gesture end calls', () => {
    let t = 0
    const latch = createMoveSizeLatch(() => t)
    expect(latch.hold({ x: 1, width: 880, height: 192 })).toEqual({ x: 1, width: 880, height: 192 })
    t = MOVE_SIZE_LATCH_IDLE_MS - 1
    expect(latch.hold({ x: 2, width: 600, height: 120 })).toEqual({ x: 2, width: 880, height: 192 })
    t = MOVE_SIZE_LATCH_IDLE_MS - 1 + MOVE_SIZE_LATCH_IDLE_MS
    expect(latch.hold({ x: 3, width: 600, height: 120 })).toEqual({ x: 3, width: 600, height: 120 })
    t += 10
    latch.release()
    expect(latch.hold({ x: 4, width: 880, height: 400 })).toEqual({ x: 4, width: 880, height: 400 })
  })

  it('does not let a non-finite size replace the size held for the gesture', () => {
    const latch = createMoveSizeLatch(() => 0)
    expect(latch.hold({ width: 880, height: 192 })).toEqual({ width: 880, height: 192 })
    expect(latch.hold({ width: Number.NaN, height: 192 })).toEqual({ width: 880, height: 192 })
    expect(latch.hold({ width: 880, height: Number.POSITIVE_INFINITY })).toEqual({ width: 880, height: 192 })
    latch.release()
    expect(latch.hold({ width: Number.NaN, height: 10 })).toEqual({ width: Number.NaN, height: 10 })
    expect(latch.hold({ width: 640, height: 80 })).toEqual({ width: 640, height: 80 })
  })

  it('anchors drag steps to OS cursor so stale Blink e.screenX deltas never bounce the orb backward', () => {
    let t = 0
    const latch = createMoveSizeLatch(() => t)
    let win = { x: 500, y: -600, width: 51, height: 51 }
    // User presses at center (525, -575) and drags +12 right, +6 down to (537, -569).
    const step1 = latch.resolveStep!(win, 12, 6, { x: 537, y: -569 })
    expect(step1).toEqual({ dx: 12, dy: 6 })
    win = { ...win, x: win.x + step1.dx, y: win.y + step1.dy }
    expect(win).toMatchObject({ x: 512, y: -594 })

    // Next frame: window moved but Blink's cached window.screenX lagged, sending a bogus -12,-6 bounce-back
    // while the real OS cursor actually advanced to (545, -565).
    t += 8
    const step2 = latch.resolveStep!(win, -12, -6, { x: 545, y: -565 })
    expect(step2).toEqual({ dx: 8, dy: 4 })
    win = { ...win, x: win.x + step2.dx, y: win.y + step2.dy }
    expect(win).toMatchObject({ x: 520, y: -590 })

    // Even if OS getBounds() lagged by a frame (still reporting x=512), target still lands on exact cursor - offset.
    t += 8
    const step3 = latch.resolveStep!({ ...win, x: 512 }, -8, 0, { x: 545, y: -565 })
    expect(step3).toEqual({ dx: 8, dy: 0 })

    // If the cursor is stationary and Blink sends a bounce-back, step resolves to 0,0 (no bounce).
    t += 8
    const step4 = latch.resolveStep!(win, -10, -5, { x: 545, y: -565 })
    expect(step4).toEqual({ dx: 0, dy: 0 })

    latch.release()
  })

  it('falls back to raw (dx, dy) when cursor is null or far away (synthetic Playwright / unit test drag)', () => {
    const latch = createMoveSizeLatch(() => 0)
    const win = { x: 500, y: 100, width: 51, height: 51 }
    expect(latch.resolveStep!(win, 15, -8, null)).toEqual({ dx: 15, dy: -8 })
    expect(latch.resolveStep!(win, 15, -8, { x: 50, y: 800 })).toEqual({ dx: 15, dy: -8 })
  })
})

describe('overlayMouseIgnore', () => {
  const base = {
    platform: 'win32' as NodeJS.Platform,
    hideClickThrough: false,
    pointerOverAir: false,
    onboardingLive: false
  }

  it('hides without forwarding, forwards Windows air, and otherwise takes the mouse', () => {
    expect(overlayMouseIgnore({ ...base, hideClickThrough: true, pointerOverAir: true })).toEqual({
      ignore: true,
      forward: false
    })
    expect(overlayMouseIgnore({ ...base, platform: 'darwin', hideClickThrough: true })).toEqual({
      ignore: true,
      forward: false
    })
    expect(overlayMouseIgnore({ ...base, pointerOverAir: true })).toEqual({ ignore: true, forward: true })
    expect(overlayMouseIgnore(base)).toEqual({ ignore: false, forward: false })
    expect(overlayMouseIgnore({ ...base, pointerOverAir: true, onboardingLive: true })).toEqual({
      ignore: false,
      forward: false
    })
    expect(overlayMouseIgnore({ ...base, platform: 'darwin', pointerOverAir: true })).toEqual({
      ignore: false,
      forward: false
    })
    expect(overlayMouseIgnore({ ...base, platform: 'linux', pointerOverAir: true })).toEqual({
      ignore: false,
      forward: false
    })
  })
})

const display: DisplayInfo = {
  id: 1,
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  workArea: { x: 0, y: 0, width: 1920, height: 1040 }
}

function fakeClock(): PassTimers & { advance(ms: number): void } {
  let now = 0
  let next = 1
  const timers = new Map<number, { at: number; run: () => void }>()
  return {
    setTimeout(run, ms) {
      const id = next++
      timers.set(id, { at: now + ms, run })
      return id
    },
    clearTimeout(handle) {
      timers.delete(handle as number)
    },
    advance(ms) {
      const target = now + ms
      for (;;) {
        const due = [...timers.entries()].filter(([, timer]) => timer.at <= target).sort((a, b) => a[1].at - b[1].at)[0]
        if (!due) break
        timers.delete(due[0])
        now = due[1].at
        due[1].run()
      }
      now = target
    }
  }
}

function passWith(decision: OverlayMouseIgnore): Array<{ ignore: boolean; forward: boolean }> {
  const calls: Array<{ ignore: boolean; forward: boolean }> = []
  const bounds: Rect = { x: 10, y: 10, width: 880, height: 120 }
  const win = new EventEmitter() as EventEmitter & {
    isDestroyed(): boolean
    getBounds(): Rect
    setBounds(next: Rect): void
    isVisible(): boolean
    isAlwaysOnTop(): boolean
    showInactive(): void
    setContentProtection(): void
    setIgnoreMouseEvents(on: boolean, options?: { forward?: boolean }): void
  }
  Object.assign(win, {
    isDestroyed: () => false,
    getBounds: () => ({ ...bounds }),
    setBounds: (next: Rect) => Object.assign(bounds, next),
    isVisible: () => true,
    isAlwaysOnTop: () => true,
    showInactive: () => undefined,
    setContentProtection: () => undefined,
    setIgnoreMouseEvents(on: boolean, options?: { forward?: boolean }) {
      calls.push({ ignore: on, forward: options?.forward === true })
    }
  })
  const live: OverlayLive = {
    layout: 'bar',
    parked: false,
    contentProtection: true,
    clickThrough: decision.ignore,
    clickThroughForward: decision.forward,
    exclusive: false,
    delegateBounds: false
  }
  const reconciler = createOverlayReconciler({
    window: () => win,
    displays: () => [display],
    live: () => live,
    delegateReanchor: () => undefined,
    assertAlwaysOnTop: () => undefined,
    topEdgePosition: () => ({ x: 0, y: 0 }),
    barMinHeight: 44,
    timers: fakeClock(),
    powerMonitor: new EventEmitter(),
    screen: new EventEmitter()
  })
  reconciler.start()
  reconciler.bindWindow(win)
  reconciler.captureDesired()
  reconciler.trigger('resume')
  reconciler.dispose()
  return calls
}

describe('reconcile keeps the air decision', () => {
  it('a pass after a Windows air report keeps ignore with forwarding, and hide does not forward', () => {
    const air = overlayMouseIgnore({
      platform: 'win32',
      hideClickThrough: false,
      pointerOverAir: true,
      onboardingLive: false
    })
    expect(air).toEqual({ ignore: true, forward: true })
    expect(passWith(air)).toEqual([{ ignore: true, forward: true }])

    const hide = overlayMouseIgnore({
      platform: 'win32',
      hideClickThrough: true,
      pointerOverAir: true,
      onboardingLive: false
    })
    expect(passWith(hide)).toEqual([{ ignore: true, forward: false }])

    const tour = overlayMouseIgnore({
      platform: 'win32',
      hideClickThrough: false,
      pointerOverAir: true,
      onboardingLive: true
    })
    expect(passWith(tour)).toEqual([{ ignore: false, forward: false }])

    const mac = overlayMouseIgnore({
      platform: 'darwin',
      hideClickThrough: false,
      pointerOverAir: true,
      onboardingLive: false
    })
    expect(passWith(mac)).toEqual([{ ignore: false, forward: false }])
  })

  it('a later pass still forwards, and a drift pass picks up forwarding when only that bit changes', () => {
    const calls: Array<{ ignore: boolean; forward: boolean }> = []
    const bounds: Rect = { x: 10, y: 10, width: 880, height: 120 }
    const win = new EventEmitter() as EventEmitter & {
      onTop: boolean
      isDestroyed(): boolean
      getBounds(): Rect
      setBounds(next: Rect): void
      isVisible(): boolean
      isAlwaysOnTop(): boolean
      showInactive(): void
      setContentProtection(): void
      setIgnoreMouseEvents(on: boolean, options?: { forward?: boolean }): void
    }
    win.onTop = true
    Object.assign(win, {
      isDestroyed: () => false,
      getBounds: () => ({ ...bounds }),
      setBounds: (next: Rect) => Object.assign(bounds, next),
      isVisible: () => true,
      isAlwaysOnTop: () => win.onTop,
      showInactive: () => undefined,
      setContentProtection: () => undefined,
      setIgnoreMouseEvents(on: boolean, options?: { forward?: boolean }) {
        calls.push({ ignore: on, forward: options?.forward === true })
      }
    })
    const live: OverlayLive = {
      layout: 'bar',
      parked: false,
      contentProtection: true,
      clickThrough: true,
      clickThroughForward: true,
      exclusive: false,
      delegateBounds: false
    }
    const clock = fakeClock()
    const reconciler = createOverlayReconciler({
      window: () => win,
      displays: () => [display],
      live: () => live,
      delegateReanchor: () => undefined,
      assertAlwaysOnTop: () => {
        win.onTop = true
      },
      topEdgePosition: () => ({ x: 0, y: 0 }),
      barMinHeight: 44,
      timers: clock,
      powerMonitor: new EventEmitter(),
      screen: new EventEmitter()
    })
    reconciler.start()
    reconciler.bindWindow(win)
    reconciler.captureDesired()
    reconciler.trigger('resume')
    expect(calls[0]).toEqual({ ignore: true, forward: true })
    clock.advance(3000)
    expect(calls.at(-1)).toEqual({ ignore: true, forward: true })

    live.clickThroughForward = false
    const beforeDrift = calls.length
    clock.advance(3000)
    win.onTop = false
    win.emit('always-on-top-changed')
    expect(calls.length).toBe(beforeDrift + 1)
    expect(calls.at(-1)).toEqual({ ignore: true, forward: false })

    live.clickThroughForward = true
    win.onTop = false
    win.emit('always-on-top-changed')
    expect(calls.at(-1)).toEqual({ ignore: true, forward: true })
    reconciler.dispose()
  })
})

describe('main wires the latch and the air report into the live click-through', () => {
  const index = readModuleSource(__dirname, '../index').text

  it('holds the drag size, releases it on resize and on gesture end, and registers the air report', () => {
    expect(index).toContain('moveSizeLatch.hold(w.getBounds())')
    const resize = index.slice(
      index.indexOf('ipcMain.handle(IPC.windowResize'),
      index.indexOf('ipcMain.handle(IPC.windowMode')
    )
    const move = index.slice(
      index.indexOf('ipcMain.handle(IPC.windowMoveBy'),
      index.indexOf('ipcMain.handle(IPC.windowHide')
    )
    expect(resize).toContain('moveSizeLatch.release()')
    expect(move).toContain('moveSizeLatch.release()')
    expect(index).toContain('registerOverlayAirIpc(')
    expect(index).toContain('clickThrough: overlayClickThrough()')
    expect(index).toContain('clickThroughForward: overlayClickThroughForward()')
    expect(index).toContain('pointer.forward ? { forward: true } : undefined')
    const reveal = index.slice(index.indexOf('disableClickThrough:'), index.indexOf('function reveal('))
    expect(reveal).toContain('overlayPointerOverAir = false')
    expect(reveal.indexOf('overlayPointerOverAir = false')).toBeLessThan(reveal.indexOf('setIgnoreMouseEvents(false)'))
    expect(reveal).toContain('setIgnoreMouseEvents(false)')
    expect(reveal).not.toContain('applyHideClickThrough')
  })

  it('a renderer crash and a replacing navigation clear air and re-apply click-through', () => {
    const call = 'resetOverlayAir(() => (overlayPointerOverAir = false), applyHideClickThrough)'
    const gone = index.slice(
      index.indexOf("win.webContents.on('render-process-gone'"),
      index.indexOf('const rendererUrl = overlayRendererUrl()')
    )
    const navStart = index.indexOf("win.webContents.on('did-start-navigation'")
    const nav = index.slice(navStart, index.indexOf('bindRendererResets', navStart))
    const reveal = index.slice(index.indexOf('disableClickThrough:'), index.indexOf('function reveal('))
    const resetAt = gone.indexOf('resetOverlayAir(')
    const cleared = gone.indexOf("applyOverlayChrome({ type: 'renderer-gone' })")
    expect(gone).toContain(call)
    expect(gone).toMatch(
      /try \{\s*resetOverlayAir\(\(\) => \(overlayPointerOverAir = false\), applyHideClickThrough\)\s*\} catch \{\s*\/\* still reload \*\/\s*\}/
    )
    // This head clears the pill through overlay chrome, not `isMinimized = false`.
    expect(cleared, 'renderer-gone clears the pill').toBeGreaterThan(-1)
    expect(resetAt).toBeGreaterThan(cleared)
    expect(resetAt).toBeLessThan(gone.indexOf('exclusiveStageLive()'))
    expect(nav).toMatch(/if \(win === self && isMainFrame && !isInPlace\) hardStopInputSession\('owner-replaced'\)/)
    expect(nav.indexOf("hardStopInputSession('owner-replaced')")).toBeLessThan(nav.indexOf('resetOverlayAir('))
    expect(nav).toContain(call)
    expect(nav).toMatch(/if \(win === self && isMainFrame && !isInPlace\)\s+resetOverlayAir\(/)
    expect(reveal).not.toContain('resetOverlayAir')
  })
})

describe('resetOverlayAir', () => {
  function applied(pointerOverAir: boolean, hideClickThrough: boolean): OverlayMouseIgnore {
    return overlayMouseIgnore({
      platform: 'win32',
      hideClickThrough,
      pointerOverAir,
      onboardingLive: false
    })
  }

  it('a renderer reload or crash that had air true leaves the widget clickable', () => {
    let pointerOverAir = true
    const seen: OverlayMouseIgnore[] = []
    const apply = (): void => {
      seen.push(applied(pointerOverAir, false))
    }
    apply()
    expect(seen[0]).toEqual({ ignore: true, forward: true })
    resetOverlayAir(() => {
      pointerOverAir = false
    }, apply)
    expect(pointerOverAir).toBe(false)
    expect(seen.at(-1)).toEqual({ ignore: false, forward: false })
  })

  it('clears the air flag before re-applying, including when re-apply throws', () => {
    let pointerOverAir = true
    const order: string[] = []
    expect(() =>
      resetOverlayAir(
        () => {
          order.push('clear')
          pointerOverAir = false
        },
        () => {
          order.push('apply')
          expect(pointerOverAir).toBe(false)
          throw new Error('headless')
        }
      )
    ).toThrow('headless')
    expect(order).toEqual(['clear', 'apply'])
    expect(pointerOverAir).toBe(false)
  })

  it('a reset during hide rest still ignores the window and does not forward', () => {
    let pointerOverAir = true
    let seen: OverlayMouseIgnore | undefined
    resetOverlayAir(
      () => {
        pointerOverAir = false
      },
      () => {
        seen = applied(pointerOverAir, true)
      }
    )
    expect(seen).toEqual({ ignore: true, forward: false })
  })
})
