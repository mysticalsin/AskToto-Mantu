/**
 * state.useAsk.stop-reason.test.ts: how an ask ends (stopped by the person, cancelled by the app, or failed)
 * and what the answer card is told about it.
 *
 * Same purpose-built hooks host as state.useAsk.test.ts (no DOM in this repo's node environment): setState
 * calls are queued and applied in a later microtask, every other hook is a dependency-aware stand-in.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { StreamDelta, StreamDone, StreamError, StreamMeta } from '@shared/ipc'

type Cleanup = void | (() => void)

const host = vi.hoisted(() => {
  let hooks: Array<Record<string, unknown>> = []
  let hookIndex = 0
  let pendingUpdates: Array<() => void> = []
  let flushScheduled = false
  let onSettled: () => void = () => {}

  function sameDepsInner(a: unknown[] | undefined, b: unknown[] | undefined): boolean {
    if (!a || !b || a.length !== b.length) return false
    return a.every((v, i) => Object.is(v, b[i]))
  }
  function scheduleFlush(): void {
    if (flushScheduled) return
    flushScheduled = true
    queueMicrotask(() => {
      flushScheduled = false
      const updates = pendingUpdates
      pendingUpdates = []
      for (const apply of updates) apply()
      onSettled()
    })
  }
  return {
    useState<T>(initial: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void] {
      const i = hookIndex++
      if (!(i in hooks)) hooks[i] = { v: typeof initial === 'function' ? (initial as () => T)() : initial }
      const slot = hooks[i] as { v: T }
      const setter = (next: T | ((prev: T) => T)): void => {
        pendingUpdates.push(() => {
          slot.v = typeof next === 'function' ? (next as (prev: T) => T)(slot.v) : next
        })
        scheduleFlush()
      }
      return [slot.v, setter]
    },
    useRef<T>(initial: T): { current: T } {
      const i = hookIndex++
      if (!(i in hooks)) hooks[i] = { current: initial }
      return hooks[i] as { current: T }
    },
    useCallback<T>(fn: T, deps: unknown[]): T {
      const i = hookIndex++
      const slot = hooks[i] as { fn: T; deps: unknown[] } | undefined
      if (!slot || !sameDepsInner(slot.deps, deps)) {
        hooks[i] = { fn, deps }
        return fn
      }
      return slot.fn
    },
    useMemo<T>(factory: () => T, deps: unknown[]): T {
      const i = hookIndex++
      const slot = hooks[i] as { value: T; deps: unknown[] } | undefined
      if (!slot || !sameDepsInner(slot.deps, deps)) {
        const value = factory()
        hooks[i] = { value, deps }
        return value
      }
      return slot.value
    },
    useEffect(effect: () => Cleanup, deps: unknown[]): void {
      const i = hookIndex++
      const slot = hooks[i] as { deps: unknown[]; cleanup?: () => void } | undefined
      if (!slot || !sameDepsInner(slot.deps, deps)) {
        slot?.cleanup?.()
        const cleanup = effect()
        hooks[i] = { deps, cleanup: cleanup ?? undefined }
      }
    },
    startTransition(fn: () => void): void {
      fn()
    },
    __reset(): void {
      hooks = []
      hookIndex = 0
      pendingUpdates = []
      flushScheduled = false
      onSettled = () => {}
    },
    __resetIndexForRender(): void {
      hookIndex = 0
    },
    __setOnSettled(fn: () => void): void {
      onSettled = fn
    },
    async __settle(): Promise<void> {
      // Cross a real macrotask boundary first so a requestAnimationFrame-scheduled flush actually runs and
      // enqueues its setState, then drain microtasks so that queued update is applied and the render fires.
      await new Promise((resolve) => setTimeout(resolve, 0))
      await Promise.resolve()
      await Promise.resolve()
    }
  }
})

vi.mock('react', () => ({
  useState: host.useState,
  useRef: host.useRef,
  useCallback: host.useCallback,
  useMemo: host.useMemo,
  useEffect: host.useEffect,
  startTransition: host.startTransition
}))

// Imported AFTER the mock is declared (vitest hoists vi.mock above imports).
import { answerEnding, useAsk } from './state'

type TotoStub = {
  ask: ReturnType<typeof vi.fn>
  attachDroppedFiles: ReturnType<typeof vi.fn>
  cancel: ReturnType<typeof vi.fn>
  reportDisplayReceipt: ReturnType<typeof vi.fn>
  reportCardOutcome: ReturnType<typeof vi.fn>
  onDelta: (cb: (d: StreamDelta) => void) => () => void
  onDone: (cb: (d: StreamDone) => void) => () => void
  onMeta: (cb: (d: unknown) => void) => () => void
  onError: (cb: (d: unknown) => void) => () => void
  __fireDelta: (d: StreamDelta) => void
  __fireDone: (d: StreamDone) => void
  __fireMeta: (m: StreamMeta) => void
  __fireError: (e: StreamError) => void
}

// state.ts batches every delta after the first via requestAnimationFrame, which node doesn't provide.
;(globalThis as unknown as { requestAnimationFrame: (cb: () => void) => number }).requestAnimationFrame = (cb) =>
  setTimeout(cb, 0) as unknown as number
;(globalThis as unknown as { cancelAnimationFrame: (id: number) => void }).cancelAnimationFrame = (id) =>
  clearTimeout(id)

function installTotoStub(): TotoStub {
  let deltaCb: ((d: StreamDelta) => void) | null = null
  let doneCb: ((d: StreamDone) => void) | null = null
  let metaCb: ((m: StreamMeta) => void) | null = null
  let errorCb: ((e: StreamError) => void) | null = null
  const stub: TotoStub = {
    ask: vi.fn().mockResolvedValue(undefined),
    attachDroppedFiles: vi.fn().mockResolvedValue({ ok: true, attachments: [], rejected: [] }),
    cancel: vi.fn().mockResolvedValue(undefined),
    reportDisplayReceipt: vi.fn().mockResolvedValue(undefined),
    reportCardOutcome: vi.fn().mockResolvedValue(undefined),
    onDelta: (cb) => {
      deltaCb = cb
      return () => {
        deltaCb = null
      }
    },
    onDone: (cb) => {
      doneCb = cb
      return () => {
        doneCb = null
      }
    },
    onMeta: (cb) => {
      metaCb = cb as (m: StreamMeta) => void
      return () => {
        metaCb = null
      }
    },
    onError: (cb) => {
      errorCb = cb as (e: StreamError) => void
      return () => {
        errorCb = null
      }
    },
    __fireDelta: (d) => deltaCb?.(d),
    __fireDone: (d) => doneCb?.(d),
    __fireMeta: (m) => metaCb?.(m),
    __fireError: (e) => errorCb?.(e)
  }
  ;(globalThis as unknown as { window: { toto: TotoStub } }).window = { toto: stub }
  return stub
}

/** Drives useAsk() like a tiny renderHook: re-invokes it after every settled batch and exposes the latest result. */
function renderAsk(): { result: ReturnType<typeof useAsk> } {
  const box = { result: undefined as unknown as ReturnType<typeof useAsk> }
  const doRender = (): void => {
    host.__resetIndexForRender()
    box.result = useAsk()
  }
  host.__setOnSettled(doRender)
  doRender()
  return box as { result: ReturnType<typeof useAsk> }
}

describe('how an ask ends', () => {
  let toto: TotoStub

  beforeEach(() => {
    host.__reset()
    toto = installTotoStub()
  })

  it('gives a failure with an empty message a real error, so it is never read as a stop', async () => {
    const view = renderAsk()
    const id = view.result.run({ mode: 'answer' })
    await host.__settle()
    toto.__fireError({ id, message: '' })
    await host.__settle()
    expect(view.result.answer).toMatchObject({ id, completion: 'incomplete', streaming: false })
    expect(view.result.answer?.error).toBeTruthy()
  })

  it('keeps the partial text of an ordinary ask stopped after output began (PE-2)', async () => {
    const view = renderAsk()
    const id = view.result.run({ mode: 'answer', prompt: 'B', label: 'B' })
    await host.__settle()
    toto.__fireDelta({ id, text: 'Alternate pl' })
    const snapshot = view.result.cancel()
    expect(snapshot).toMatchObject({ id, text: 'Alternate pl', completion: 'incomplete', error: null })
  })

  it('reads a stop the person asked for as stopped', async () => {
    const view = renderAsk()
    const id = view.result.run({ mode: 'answer', prompt: 'B', label: 'B' })
    await host.__settle()
    toto.__fireDelta({ id, text: 'Alternate pl' })
    const snapshot = view.result.cancel('user')
    await host.__settle()
    expect(snapshot).toMatchObject({ id, completion: 'incomplete', error: null, stoppedByUser: true })
    expect(answerEnding(view.result.answer)).toBe('stopped')
  })

  it('does not read a cancel the app made as a stop the person asked for', async () => {
    const view = renderAsk()
    const id = view.result.run({ mode: 'answer', prompt: 'B', label: 'B' })
    await host.__settle()
    toto.__fireDelta({ id, text: 'Alternate pl' })
    const snapshot = view.result.cancel()
    await host.__settle()
    expect(snapshot?.stoppedByUser).toBeFalsy()
    expect(answerEnding(view.result.answer)).toBe('incomplete')
  })

  it('reports finished, failed and missing answers as they are', async () => {
    const view = renderAsk()
    const id = view.result.run({ mode: 'answer' })
    await host.__settle()
    toto.__fireDelta({ id, text: 'Done.' })
    toto.__fireDone({ id })
    await host.__settle()
    expect(answerEnding(view.result.answer)).toBe('complete')
    const failed = view.result.run({ mode: 'answer' })
    await host.__settle()
    toto.__fireError({ id: failed, message: 'The provider refused the request.' })
    await host.__settle()
    expect(answerEnding(view.result.answer)).toBe('incomplete')
    expect(answerEnding(null)).toBeUndefined()
  })
})
