import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Cleanup = void | (() => void)

/**
 * This focused hooks host is enough for `useAutoResize`: it gives the callback ref stable refs and
 * callbacks without adding a DOM test dependency to the node-based renderer suite.
 */
const host = vi.hoisted(() => {
  let hooks: unknown[] = []
  let hookIndex = 0
  return {
    useRef<T>(initial: T): { current: T } {
      const i = hookIndex++
      if (!(i in hooks)) hooks[i] = { current: initial }
      return hooks[i] as { current: T }
    },
    useCallback<T>(fn: T): T {
      hookIndex++
      return fn
    },
    useEffect(_effect: () => Cleanup): void {
      hookIndex++
    },
    useMemo<T>(factory: () => T): T {
      hookIndex++
      return factory()
    },
    useState<T>(initial: T): [T, () => void] {
      hookIndex++
      return [initial, () => {}]
    },
    startTransition(fn: () => void): void {
      fn()
    },
    reset(): void {
      hooks = []
      hookIndex = 0
    }
  }
})

vi.mock('react', () => ({
  useRef: host.useRef,
  useCallback: host.useCallback,
  useEffect: host.useEffect,
  useMemo: host.useMemo,
  useState: host.useState,
  startTransition: host.startTransition
}))

import { useAutoResize } from './state'

class ResizeObserverStub {
  static instances: ResizeObserverStub[] = []
  readonly observe = vi.fn()
  readonly disconnect = vi.fn()

  constructor(private readonly callback: () => void) {
    ResizeObserverStub.instances.push(this)
  }

  fire(): void {
    this.callback()
  }
}

class MutationObserverStub {
  static instances: MutationObserverStub[] = []
  readonly observe = vi.fn()
  readonly disconnect = vi.fn()

  constructor(private readonly callback: (records: MutationRecord[]) => void) {
    MutationObserverStub.instances.push(this)
  }

  fire(records: MutationRecord[] = [{ type: 'attributes' } as MutationRecord]): void {
    this.callback(records)
  }
}

function rootElement(): HTMLElement {
  return {
    getBoundingClientRect: () => ({ top: 0, bottom: 90 }),
    querySelector: () => null,
    querySelectorAll: () => []
  } as unknown as HTMLElement
}

describe('useAutoResize frame scheduling', () => {
  const resize = vi.fn()
  const frameCallbacks = new Map<number, FrameRequestCallback>()
  const requestFrame = vi.fn((callback: FrameRequestCallback): number => {
    const id = frameCallbacks.size + 1
    frameCallbacks.set(id, callback)
    return id
  })
  const cancelFrame = vi.fn((id: number): void => {
    frameCallbacks.delete(id)
  })

  beforeEach(() => {
    host.reset()
    ResizeObserverStub.instances = []
    MutationObserverStub.instances = []
    frameCallbacks.clear()
    requestFrame.mockClear()
    cancelFrame.mockClear()
    resize.mockClear()
    vi.stubGlobal('ResizeObserver', ResizeObserverStub)
    vi.stubGlobal('MutationObserver', MutationObserverStub)
    vi.stubGlobal('requestAnimationFrame', requestFrame)
    vi.stubGlobal('cancelAnimationFrame', cancelFrame)
    vi.stubGlobal('window', { toto: { resize } })
    vi.stubGlobal('document', { visibilityState: 'visible' })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('coalesces normal resize notifications into one animation-frame measurement', async () => {
    const setRoot = useAutoResize()
    setRoot(rootElement())
    ResizeObserverStub.instances[0].fire()
    MutationObserverStub.instances[0].fire()

    expect(requestFrame).toHaveBeenCalledTimes(1)
    await Promise.resolve()
    expect(resize).not.toHaveBeenCalled()

    const frame = frameCallbacks.get(1)
    expect(frame).toBeTypeOf('function')
    frame?.(0)
    expect(resize).toHaveBeenCalledTimes(1)
  })

  it('uses one bounded microtask fallback only while the renderer is hidden', async () => {
    ;(document as { visibilityState: string }).visibilityState = 'hidden'
    const setRoot = useAutoResize()
    setRoot(rootElement())
    ResizeObserverStub.instances[0].fire()
    MutationObserverStub.instances[0].fire()

    expect(requestFrame).toHaveBeenCalledTimes(1)
    await Promise.resolve()
    expect(resize).toHaveBeenCalledTimes(1)
    await Promise.resolve()
    expect(resize).toHaveBeenCalledTimes(1)
    expect(cancelFrame).toHaveBeenCalledWith(1)
  })

  it('resets lastSentRef immediately on data-surface-view change while keeping same-surface shrink debounced', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      let height = 814
      let surfaceView = 'settings:panel:idle:notx'
      const el = {
        getBoundingClientRect: () => ({ top: 0, bottom: height }),
        querySelector: () => null,
        querySelectorAll: () => [],
        getAttribute: (name: string) => (name === 'data-surface-view' ? surfaceView : null)
      } as unknown as HTMLElement

      const flushFrame = (): void => {
        const entries = Array.from(frameCallbacks.entries())
        frameCallbacks.clear()
        for (const [, cb] of entries) cb(0)
      }

      const setRoot = useAutoResize()
      setRoot(el)
      flushFrame()
      expect(resize).toHaveBeenLastCalledWith(816, undefined)

      // Same-surface shrink stays debounced behind SHRINK_SETTLE_MS (300ms).
      height = 500
      ResizeObserverStub.instances[0].fire()
      flushFrame()
      expect(resize).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(299)
      expect(resize).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(1)
      expect(resize).toHaveBeenCalledTimes(2)
      expect(resize).toHaveBeenLastCalledWith(504, undefined)

      // Grow back to Settings height on the same surface.
      height = 814
      ResizeObserverStub.instances[0].fire()
      flushFrame()
      expect(resize).toHaveBeenCalledTimes(3)
      expect(resize).toHaveBeenLastCalledWith(816, undefined)

      // Surface swap (Settings 816px -> live Copilot 262px): pushes immediately on the very first rAF.
      surfaceView = 'copilot:bar:listen:notx'
      height = 262
      ResizeObserverStub.instances[0].fire()
      flushFrame()
      expect(resize).toHaveBeenCalledTimes(4)
      expect(resize).toHaveBeenLastCalledWith(264, undefined)
    } finally {
      vi.useRealTimers()
    }
  })

  it('skips resize IPC while data-settings-surface or data-morphing is active and resumes once cleared', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      let height = 800
      const attrs = new Set<string>(['data-settings-surface'])
      const el = {
        getBoundingClientRect: () => ({ top: 0, bottom: height }),
        querySelector: () => null,
        querySelectorAll: () => [],
        getAttribute: () => 'settings:panel:idle:notx',
        hasAttribute: (name: string) => attrs.has(name)
      } as unknown as HTMLElement

      const flushFrame = (): void => {
        const entries = Array.from(frameCallbacks.entries())
        frameCallbacks.clear()
        for (const [, cb] of entries) cb(0)
      }

      const setRoot = useAutoResize()
      setRoot(el)
      flushFrame()
      height = 824
      ResizeObserverStub.instances[0].fire()
      MutationObserverStub.instances[0].fire()
      flushFrame()
      expect(resize).not.toHaveBeenCalled()

      // Switch guard to data-morphing (orb expand/collapse): still zero resize IPCs.
      attrs.delete('data-settings-surface')
      attrs.add('data-morphing')
      height = 120
      ResizeObserverStub.instances[0].fire()
      MutationObserverStub.instances[0].fire()
      flushFrame()
      expect(resize).not.toHaveBeenCalled()

      // Clearing both guards resumes measurement on the next attribute mutation and frame.
      attrs.delete('data-morphing')
      MutationObserverStub.instances[0].fire()
      flushFrame()
      expect(resize).toHaveBeenCalledTimes(1)
      expect(resize).toHaveBeenLastCalledWith(144, undefined)
    } finally {
      vi.useRealTimers()
    }
  })

  it('heals a clipped top bar when window resizes from parked Hide (2px) to an 84px bar without looping', () => {
    const listeners = new Map<string, () => void>()
    const win = {
      innerHeight: 2,
      toto: { resize },
      addEventListener: vi.fn((type: string, fn: () => void) => listeners.set(type, fn)),
      removeEventListener: vi.fn((type: string, fn: () => void) => {
        if (listeners.get(type) === fn) listeners.delete(type)
      })
    }
    vi.stubGlobal('window', win)

    const el = {
      getBoundingClientRect: () => ({ top: 0, bottom: 110 }),
      querySelector: () => null,
      querySelectorAll: () => []
    } as unknown as HTMLElement

    const flushFrame = (): void => {
      const entries = Array.from(frameCallbacks.entries())
      frameCallbacks.clear()
      for (const [, cb] of entries) cb(0)
    }

    const setRoot = useAutoResize()
    setRoot(el)
    flushFrame()
    // Initial push while parked in Hide (110 -> quantized 120)
    expect(resize).toHaveBeenCalledTimes(1)
    expect(resize).toHaveBeenLastCalledWith(120, undefined)

    // Main restores window to 84px (BAR_HEIGHT), clipping the 110px bar
    win.innerHeight = 84
    listeners.get('resize')?.()
    flushFrame()
    expect(resize).toHaveBeenCalledTimes(2)
    expect(resize).toHaveBeenLastCalledWith(120, undefined)

    // Repeated resize at the same clamped 84px viewport does NOT loop
    listeners.get('resize')?.()
    flushFrame()
    expect(resize).toHaveBeenCalledTimes(2)

    // Detaching removes the window resize listener cleanly
    setRoot(null)
    expect(listeners.size).toBe(0)
  })
})
