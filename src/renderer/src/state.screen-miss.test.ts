/**
 * MF-102. A typed question never captures the screen. Main's `usedScreen: false` means "this ask
 * asked to see the screen and nothing was attached". The re-capture banner is that miss. A question
 * that did not ask must not become one.
 *
 * These cases live here, not in state.useAsk.test.ts: that file is already over 800 lines (C-15).
 * The hooks host matches that file: setState runs in a later microtask, the way React 18 batches.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StreamDelta, StreamDone, StreamError, StreamMeta } from '@shared/ipc'
import type { AskRequest } from './lib/ask-types'

type Cleanup = void | (() => void)

const host = vi.hoisted(() => {
  let hooks: Array<Record<string, unknown>> = []
  let hookIndex = 0
  let pendingUpdates: Array<() => void> = []
  let flushScheduled = false
  let onSettled: () => void = () => {}

  function sameDeps(a: unknown[] | undefined, b: unknown[] | undefined): boolean {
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
      if (!slot || !sameDeps(slot.deps, deps)) {
        hooks[i] = { fn, deps }
        return fn
      }
      return slot.fn
    },
    useMemo<T>(factory: () => T, deps: unknown[]): T {
      const i = hookIndex++
      const slot = hooks[i] as { value: T; deps: unknown[] } | undefined
      if (!slot || !sameDeps(slot.deps, deps)) {
        const value = factory()
        hooks[i] = { value, deps }
        return value
      }
      return slot.value
    },
    useEffect(effect: () => Cleanup, deps: unknown[]): void {
      const i = hookIndex++
      const slot = hooks[i] as { deps: unknown[]; cleanup?: () => void } | undefined
      if (!slot || !sameDeps(slot.deps, deps)) {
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

import { useAsk } from './state'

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
  __fireMeta: (m: StreamMeta) => void
}

;(globalThis as unknown as { requestAnimationFrame: (cb: () => void) => number }).requestAnimationFrame = (cb) =>
  setTimeout(cb, 0) as unknown as number
;(globalThis as unknown as { cancelAnimationFrame: (id: number) => void }).cancelAnimationFrame = (id) =>
  clearTimeout(id)

function installTotoStub(): TotoStub {
  let metaCb: ((m: StreamMeta) => void) | null = null
  const stub: TotoStub = {
    ask: vi.fn().mockResolvedValue(undefined),
    attachDroppedFiles: vi.fn().mockResolvedValue({ ok: true, attachments: [], rejected: [] }),
    cancel: vi.fn().mockResolvedValue(undefined),
    reportDisplayReceipt: vi.fn().mockResolvedValue(undefined),
    reportCardOutcome: vi.fn().mockResolvedValue(undefined),
    onDelta: () => () => {},
    onDone: () => () => {},
    onMeta: (cb) => {
      metaCb = cb as (m: StreamMeta) => void
      return () => {
        metaCb = null
      }
    },
    onError: () => () => {},
    __fireMeta: (m) => metaCb?.(m)
  }
  ;(globalThis as unknown as { window: { toto: TotoStub } }).window = { toto: stub }
  return stub
}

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

describe('MF-102: a question that did not ask for the screen is not a capture failure', () => {
  let toto: TotoStub

  beforeEach(() => {
    host.__reset()
    toto = installTotoStub()
  })

  const noScreen: Array<[string, AskRequest]> = [
    ['typed', { mode: 'answer', prompt: 'What is two plus two?', inputOrigin: 'user-typed' }],
    ['spoken', { mode: 'answer', prompt: 'What is two plus two?', inputOrigin: 'user-spoken-by-owner' }],
    ['plain', { mode: 'answer', prompt: 'What is two plus two?' }],
    ['suggest', { mode: 'suggest', prompt: 'nudge' }],
    ['screen flag off', { mode: 'answer', prompt: 'What is two plus two?', wantsScreenContext: false }]
  ]

  it.each(noScreen)('%s stays a text answer when main sends usedScreen false', async (_label, req) => {
    const view = renderAsk()
    const id = view.result.run(req)
    await host.__settle()
    toto.__fireMeta({ id, provider: 'anthropic', tier: 'base', usedScreen: false })
    await host.__settle()
    expect(view.result.answer?.screenMissed).not.toBe(true)
    expect(view.result.answer?.usedScreen).not.toBe(true)
  })

  it.each(['retry', 'deeper'] as const)('a %s of a typed question still does not miss the screen', async (replay) => {
    const view = renderAsk()
    view.result.run({ mode: 'answer', prompt: 'What is two plus two?', inputOrigin: 'user-typed' })
    await host.__settle()
    const id = replay === 'retry' ? view.result.retry() : view.result.deeper()
    await host.__settle()
    toto.__fireMeta({ id, provider: 'anthropic', tier: 'base', usedScreen: false })
    await host.__settle()
    expect(view.result.answer?.id).toBe(id)
    expect(view.result.answer?.screenMissed).not.toBe(true)
  })

  it('ignores a null or blank screen verdict on a typed question', async () => {
    const view = renderAsk()
    const id = view.result.run({ mode: 'answer', prompt: 'What is two plus two?', inputOrigin: 'user-typed' })
    await host.__settle()
    toto.__fireMeta({ id, provider: 'anthropic', tier: 'base', usedScreen: null as unknown as boolean })
    await host.__settle()
    expect(view.result.answer?.screenMissed).not.toBe(true)
    toto.__fireMeta({ id, provider: 'anthropic', tier: 'base', usedScreen: '' as unknown as boolean })
    await host.__settle()
    expect(view.result.answer?.screenMissed).not.toBe(true)
  })

  it('a typed question that never pointed at the screen reports no miss when none was available', async () => {
    const view = renderAsk()
    const id = view.result.run({
      mode: 'answer',
      prompt: 'How much is our renewal?',
      inputOrigin: 'user-typed',
      wantsScreenContext: true
    })
    await host.__settle()
    toto.__fireMeta({ id, provider: 'anthropic', tier: 'base', usedScreen: false })
    await host.__settle()
    expect(view.result.answer?.screenMissed).toBeFalsy()
  })

  it('a later typed question does not inherit a real screen miss', async () => {
    const view = renderAsk()
    const screen = view.result.run({ mode: 'answer', prompt: 'what is this error?', wantsScreenContext: true })
    await host.__settle()
    toto.__fireMeta({ id: screen, provider: 'anthropic', tier: 'base', usedScreen: false })
    await host.__settle()
    expect(view.result.answer?.screenMissed).toBe(true)
    const typed = view.result.run({ mode: 'answer', prompt: 'What is two plus two?', inputOrigin: 'user-typed' })
    await host.__settle()
    toto.__fireMeta({ id: typed, provider: 'anthropic', tier: 'base', usedScreen: false })
    await host.__settle()
    expect(view.result.answer?.id).toBe(typed)
    expect(view.result.answer?.screenMissed).not.toBe(true)
  })

  it('still announces a miss when the ask itself asked to see the screen', async () => {
    const view = renderAsk()
    const id = view.result.run({ mode: 'vision', image: 'ZmFrZQ==', prompt: 'read this' })
    await host.__settle()
    toto.__fireMeta({ id, provider: 'anthropic', tier: 'base', usedScreen: false })
    await host.__settle()
    expect(view.result.answer?.screenMissed).toBe(true)
    expect(view.result.answer?.usedScreen).toBe(false)
    toto.__fireMeta({ id, provider: 'anthropic', tier: 'base', usedScreen: true })
    await host.__settle()
    expect(view.result.answer?.screenMissed).toBe(false)
    expect(view.result.answer?.usedScreen).toBe(true)
  })

  it('a replay of a screen ask still announces a miss when the screen is gone', async () => {
    const view = renderAsk()
    view.result.run({ mode: 'answer', prompt: 'what is this error?', wantsScreenContext: true })
    await host.__settle()
    const id = view.result.deeper()
    await host.__settle()
    toto.__fireMeta({ id, provider: 'anthropic', tier: 'base', usedScreen: false })
    await host.__settle()
    expect(view.result.answer?.screenMissed).toBe(true)
    toto.__fireMeta({ id, provider: 'anthropic', tier: 'base', usedScreen: true })
    await host.__settle()
    expect(view.result.answer?.screenMissed).toBe(false)
  })

  it('keeps an attached screen on a typed follow-up without calling it a miss', async () => {
    const view = renderAsk()
    const id = view.result.run({ mode: 'answer', prompt: 'And the total?', inputOrigin: 'user-typed' })
    await host.__settle()
    toto.__fireMeta({ id, provider: 'anthropic', tier: 'base', usedScreen: true })
    await host.__settle()
    expect(view.result.answer?.usedScreen).toBe(true)
    expect(view.result.answer?.screenMissed).not.toBe(true)
  })

  it('leaves a typed question alone when main sends no screen verdict', async () => {
    const view = renderAsk()
    const id = view.result.run({ mode: 'answer', prompt: 'What is two plus two?', inputOrigin: 'user-typed' })
    await host.__settle()
    toto.__fireMeta({ id, provider: 'anthropic', tier: 'base' })
    await host.__settle()
    expect(view.result.answer?.screenMissed).toBeUndefined()
    expect(view.result.answer?.usedScreen).toBe(false)
  })
})
