/**
 * state.useAsk.test.ts — regression test for the "follow-up answer concatenates onto the previous
 * answer" defect in useAsk's flush().
 *
 * Root cause: flush() read the LIVE `pendingReplaceRef.current` from INSIDE the setAnswer updater, then
 * reset the ref to false on the very next line, synchronously, right after calling setAnswer. Under React
 * 18's automatic batching, setState's updater function does not run synchronously at the call site — it
 * runs later, during the batched re-render (a microtask). By the time it actually ran, the ref had already
 * been flipped to false by the line that follows the setAnswer call, so the "replace" branch was
 * unreachable and every post-reset flush appended onto whatever text was already on screen instead of
 * replacing it — visible as turn 2 rendering as turn1Text + turn2Text (e.g. "OK" + "mango77" ->
 * "OKmango77").
 *
 * There is no jsdom/@testing-library/react-style render harness anywhere in this repo (vitest runs in the
 * `node` environment; see vitest.config.ts) and this fix is not addable as a new dependency. A naive
 * SYNCHRONOUS fake `setState` (an updater invoked immediately at the call site) would NOT reproduce this
 * bug at all -- the ordering bug only exists because the updater runs AFTER the ref mutation, which only
 * happens under deferred/batched scheduling. So this test drives the real useAsk() through a minimal,
 * purpose-built hooks host that mimics exactly that one aspect of React 18: setState calls are queued and
 * applied (their updater actually invoked) in a later microtask, not synchronously inside the call that
 * enqueued them. Every other hook (useRef/useCallback/useMemo/useEffect) is a straightforward, correct
 * (dependency-array-aware) stand-in -- no DOM, no React runtime, just enough to exercise the real
 * production code in src/renderer/src/state.ts under the timing model the bug actually depends on.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { RecapWriteCoordinator, beginOwnedMeetingExit, persistRecapOnExit } from './lib/recap-write-coordinator'
import { recapPersistAction } from './lib/transcript'
import type { AttachmentView } from '@shared/attachments'
import type { StreamDelta, StreamDone, StreamError, StreamMeta } from '@shared/ipc'

type Cleanup = void | (() => void)

/** Minimal React hooks host with REAL microtask-deferred setState batching (see file header). Built via
 *  vi.hoisted because the vi.mock('react', ...) factory below and the test body both need this SAME
 *  instance, and vi.mock factories are hoisted above regular imports/const declarations. */
const host = vi.hoisted(() => {
  // vi.hoisted runs before imports, including the `vi.mock('react', ...)` factory below — the factory
  // and the test body both need the SAME host instance, so it's constructed here and reused by reference.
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
      // Cross a real macrotask boundary first so a requestAnimationFrame-scheduled flush (every delta
      // after the first — see state.ts's onDelta handler) actually runs and enqueues its setState, then
      // drain microtasks so that queued update is applied and the render callback fires.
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

// Imported AFTER the mock is declared (vitest hoists vi.mock above imports) so useAsk picks up the fake
// 'react' host above instead of a real dispatcher-less call.
import { useAsk, type AnswerState } from './state'
import { composerAttachments } from './lib/composer-attachments'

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
// Its own settle() only needs the flush to eventually run and land its setState in a microtask, so a
// setTimeout(0) stand-in is faithful enough here (this test isn't asserting anything about frame timing).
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

describe('useAsk follow-up turns replace, never concatenate', () => {
  let toto: TotoStub

  beforeEach(() => {
    host.__reset()
    toto = installTotoStub()
  })

  it("a second ask's streamed text excludes the first answer's text", async () => {
    const view = renderAsk()

    // Turn 1: ask, stream "OK", complete.
    const id1 = view.result.run({ mode: 'ask', prompt: 'first question' })
    await host.__settle()
    toto.__fireDelta({ id: id1, text: 'OK' })
    await host.__settle()
    expect(view.result.answer?.text).toBe('OK')
    toto.__fireDone({ id: id1 })
    await host.__settle()
    expect(view.result.answer).toMatchObject({ id: id1, text: 'OK', streaming: false })

    // Turn 2: ask again. Per state.ts, the stale turn-1 text is deliberately kept on screen (under the
    // NEW id) until turn 2's first real chunk lands...
    const id2 = view.result.run({ mode: 'ask', prompt: 'second question' })
    await host.__settle()
    expect(view.result.answer).toMatchObject({ id: id2, text: 'OK', streaming: true })

    // ...and that first chunk must REPLACE it, never append to it.
    toto.__fireDelta({ id: id2, text: 'mango77' })
    await host.__settle()
    expect(view.result.answer?.text).toBe('mango77')
    expect(view.result.answer?.text).not.toContain('OK')

    toto.__fireDone({ id: id2 })
    await host.__settle()
    expect(view.result.answer).toMatchObject({ id: id2, text: 'mango77', streaming: false })
  })

  it('handles a second multi-delta stream the same way after a longer first answer', async () => {
    const view = renderAsk()

    const id1 = view.result.run({ mode: 'ask', prompt: 'q1' })
    await host.__settle()
    toto.__fireDelta({ id: id1, text: 'first answer confirmed above.' })
    await host.__settle()
    toto.__fireDone({ id: id1 })
    await host.__settle()
    expect(view.result.answer?.text).toBe('first answer confirmed above.')

    const id2 = view.result.run({ mode: 'ask', prompt: 'q2' })
    await host.__settle()
    toto.__fireDelta({ id: id2, text: 'NO-' })
    await host.__settle()
    toto.__fireDelta({ id: id2, text: 'IDEA' })
    await new Promise((resolve) => setTimeout(resolve, 120)) // later chunks land with their batch, not per frame
    await host.__settle()

    expect(view.result.answer?.text).toBe('NO-IDEA')
    expect(view.result.answer?.text).not.toContain('confirmed above')
  })
})

// ─────────────────────────────────────────────────────────────────────────────────────────────────────
// MQA-180 / MQA-182 — the "Viewed screen" trust badge must never outrun the data behind it.
//
// run() sets usedScreen OPTIMISTICALLY: on the screen fast path the renderer sends an INTENT flag only
// (wantsScreenContext), and MAIN decides at send time whether its on-device description still existed.
// Retry / "Go deeper" replay that flag verbatim minutes later — long after the description expired or
// Private View went on — so the renderer cannot be the authority on whether an answer saw the screen.
// ─────────────────────────────────────────────────────────────────────────────────────────────────────
describe("MQA-180 — the screen badge follows main's verdict, not the renderer's intent", () => {
  let toto: TotoStub

  beforeEach(() => {
    host.__reset()
    toto = installTotoStub()
  })

  it('clears usedScreen when main reports the screen context was gone at send time', async () => {
    const view = renderAsk()
    const id = view.result.run({
      mode: 'answer',
      prompt: 'what am I looking at?',
      wantsScreenContext: true
    })
    await host.__settle()
    // Optimistic at run() time — all the renderer knows is that it ASKED for the screen fast path.
    expect(view.result.answer?.usedScreen).toBe(true)

    // Main injected nothing (stale/absent on-device description) and says so.
    toto.__fireMeta({ id, provider: 'anthropic', tier: 'base', usedScreen: false })
    await host.__settle()

    expect(view.result.answer?.usedScreen).toBe(false)
    expect(view.result.answer?.screenMissed).toBe(true)
  })

  it('confirms the badge when main did inject a fresh description', async () => {
    const view = renderAsk()
    const id = view.result.run({ mode: 'answer', prompt: 'what is this error?', wantsScreenContext: true })
    await host.__settle()
    toto.__fireMeta({ id, provider: 'anthropic', tier: 'base', usedScreen: true })
    await host.__settle()

    expect(view.result.answer?.usedScreen).toBe(true)
    expect(view.result.answer?.screenMissed).toBe(false)
  })

  it('leaves a real vision answer alone when main sends no screen verdict', async () => {
    const view = renderAsk()
    const id = view.result.run({ mode: 'vision', image: 'ZmFrZQ==', prompt: 'read this' })
    await host.__settle()
    // A vision ask carries the image itself, so main has no verdict to give — the renderer keeps its own.
    toto.__fireMeta({ id, provider: 'anthropic', tier: 'base' })
    await host.__settle()

    expect(view.result.answer?.usedScreen).toBe(true)
    expect(view.result.answer?.provider).toBe('anthropic')
  })
})

describe('live incomplete responses preserve buffered partial text', () => {
  it('drains the pending frame on error without retaining text from a previous request', async () => {
    host.__reset()
    const toto = installTotoStub()
    const view = renderAsk()
    const previous = view.result.run({ mode: 'recap', prompt: 'previous' })
    await host.__settle()
    toto.__fireDelta({ id: previous, text: 'Old completed notes' })
    toto.__fireDone({ id: previous })
    await host.__settle()

    const id = view.result.run({ mode: 'recap', prompt: 'current' })
    await host.__settle()
    toto.__fireDelta({ id, text: 'Current partial ' })
    toto.__fireDelta({ id, text: 'notes still buffered' })
    toto.__fireError({ id, message: 'Response incomplete. Try again.' })
    await host.__settle()
    expect(view.result.answer).toMatchObject({
      id,
      text: 'Current partial notes still buffered',
      streaming: false,
      error: 'Response incomplete. Try again.'
    })
  })
})

describe('useAsk completion and cancellation ownership', () => {
  let toto: TotoStub

  beforeEach(() => {
    host.__reset()
    toto = installTotoStub()
  })

  it('settles a rejected start IPC as incomplete without exposing raw transport errors', async () => {
    const rejected = Promise.reject(new Error('Synthetic private transport detail'))
    void rejected.catch(() => undefined) // keep the RED focused on lifecycle rather than unhandled rejection
    toto.ask.mockReturnValueOnce(rejected)
    const view = renderAsk()
    const id = view.result.run({ mode: 'recap' })
    toto.__fireDelta({ id, text: 'Current partial ' })
    toto.__fireDelta({ id, text: 'notes' }) // drain the pending frame too, not only the first token
    await host.__settle()
    expect(view.result.answer).toMatchObject({
      id,
      text: 'Current partial notes',
      completion: 'incomplete',
      streaming: false,
      error: 'Could not start the response. Please try again.'
    })
    expect(JSON.stringify(view.result.answer)).not.toContain('private transport detail')
  })

  it.each([
    'replace',
    'clear',
    'cancel',
    'done'
  ] as const)('ignores a late start rejection after %s', async (action) => {
    let reject!: (reason: Error) => void
    const pending = new Promise<void>((_resolve, fail) => {
      reject = fail
    })
    void pending.catch(() => undefined)
    toto.ask.mockReturnValueOnce(pending)
    const view = renderAsk()
    const id = view.result.run({ mode: 'recap' })
    toto.__fireDelta({ id, text: 'Original notes' })
    if (action === 'replace') view.result.run({ mode: 'answer' })
    else if (action === 'clear') view.result.clear()
    else if (action === 'cancel') view.result.cancel()
    else toto.__fireDone({ id })
    await host.__settle()
    const expected = view.result.answer
    reject(new Error('Late start rejection'))
    await host.__settle()
    expect(view.result.answer).toEqual(expected)
  })

  it('marks a new run pending and only its matching done event complete', async () => {
    const view = renderAsk()
    const id = view.result.run({ mode: 'recap', prompt: 'current notes' })
    await host.__settle()
    expect(view.result.answer).toMatchObject({ id, completion: 'pending', streaming: true, error: null })
    toto.__fireDone({ id: 'another-request' })
    await host.__settle()
    expect(view.result.answer?.completion).toBe('pending')
    toto.__fireDelta({ id, text: 'Completed notes' })
    toto.__fireDone({ id })
    await host.__settle()
    expect(view.result.answer).toMatchObject({ id, text: 'Completed notes', completion: 'complete', streaming: false })
  })

  it('forwards the recognized owner-input provenance to the main ask request', async () => {
    const view = renderAsk()
    const id = view.result.run({
      mode: 'answer',
      prompt: 'Call me Ada',
      inputOrigin: 'user-spoken-by-owner'
    })
    await host.__settle()

    expect(toto.ask).toHaveBeenCalledWith(
      expect.objectContaining({
        id,
        mode: 'answer',
        prompt: 'Call me Ada',
        inputOrigin: 'user-spoken-by-owner'
      })
    )
  })

  it('drains the current pending frame before marking an error incomplete', async () => {
    const view = renderAsk()
    const id = view.result.run({ mode: 'summary' })
    await host.__settle()
    toto.__fireDelta({ id, text: 'Partial ' })
    toto.__fireDelta({ id, text: 'buffered notes' })
    toto.__fireError({ id, message: 'The remote host aborted the response.' })
    await host.__settle()
    expect(view.result.answer).toMatchObject({
      id,
      text: 'Partial buffered notes',
      completion: 'incomplete',
      streaming: false,
      error: 'The remote host aborted the response.'
    })
  })

  it('marks a local failure incomplete and resets its error and completion on the next run', async () => {
    const view = renderAsk()
    const failed = view.result.fail('No provider available', 'Setup')
    await host.__settle()
    expect(view.result.answer).toMatchObject({ id: failed, completion: 'incomplete', error: 'No provider available' })
    const id = view.result.run({ mode: 'answer' })
    await host.__settle()
    expect(view.result.answer).toMatchObject({ id, completion: 'pending', error: null })
    toto.__fireDone({ id })
    await host.__settle()
    expect(view.result.answer).toMatchObject({ id, completion: 'complete', error: null, text: '' })
  })

  it('returns the current buffered cancellation snapshot synchronously and rejects IPC reentrancy', async () => {
    const view = renderAsk()
    const id = view.result.run({ mode: 'recap' })
    await host.__settle()
    toto.__fireDelta({ id, text: 'Current ' })
    toto.__fireDelta({ id, text: 'unpainted tail' })
    toto.cancel.mockImplementation(() => {
      toto.__fireDelta({ id, text: ' LATE' })
      toto.__fireMeta({ id, provider: 'anthropic', tier: 'deep' })
      toto.__fireDone({ id })
      toto.__fireError({ id, message: 'Late error' })
      return Promise.resolve()
    })
    const snapshot = view.result.cancel()
    expect(snapshot).toMatchObject({
      id,
      text: 'Current unpainted tail',
      completion: 'incomplete',
      streaming: false,
      error: null
    })
    await host.__settle()
    expect(view.result.answer).toEqual(snapshot)
    expect(view.result.answer?.provider).toBeUndefined()
    toto.__fireDelta({ id, text: ' STILL LATE' })
    toto.__fireMeta({ id, provider: 'anthropic', tier: 'deep' })
    toto.__fireDone({ id })
    toto.__fireError({ id, message: 'Still late error' })
    await host.__settle()
    expect(view.result.answer).toEqual(snapshot)
  })

  it.each([
    'recap',
    'summary'
  ] as const)('does not return carried previous-answer text when %s is cancelled before output', async (mode) => {
    const view = renderAsk()
    const previous = view.result.run({ mode: 'answer' })
    await host.__settle()
    toto.__fireDelta({ id: previous, text: 'Unrelated previous answer' })
    toto.__fireDone({ id: previous })
    await host.__settle()
    const id = view.result.run({ mode })
    const snapshot = view.result.cancel()
    expect(snapshot).toMatchObject({ id, text: '', completion: 'incomplete', streaming: false })
    await host.__settle()
    expect(view.result.answer).toEqual(snapshot)
  })

  it('clears the previous answer when an ordinary ask is stopped before any output (PE-3)', async () => {
    const view = renderAsk()
    const previous = view.result.run({ mode: 'answer', prompt: 'A', label: 'A' })
    await host.__settle()
    toto.__fireDelta({ id: previous, text: 'Previous answer must not sit under the new question' })
    toto.__fireDone({ id: previous })
    await host.__settle()
    const id = view.result.run({ mode: 'answer', prompt: 'B', label: 'B' })
    const snapshot = view.result.cancel()
    expect(snapshot).toMatchObject({ id, text: '', label: 'B', completion: 'incomplete', error: null })
    await host.__settle()
    expect(view.result.answer).toEqual(snapshot)
  })

  it.each([
    'done',
    'error',
    'cancel'
  ] as const)('preserves fast first-mount tokens when %s arrives before the first paint', async (terminal) => {
    const view = renderAsk()
    const id = view.result.run({ mode: 'recap' })
    toto.__fireDelta({ id, text: 'Fast ' })
    toto.__fireDelta({ id, text: 'current notes' })
    if (terminal === 'done') toto.__fireDone({ id })
    else if (terminal === 'error') toto.__fireError({ id, message: 'Interrupted' })
    else expect(view.result.cancel()).toMatchObject({ id, text: 'Fast current notes', completion: 'incomplete' })
    await host.__settle()
    expect(view.result.answer).toMatchObject({
      id,
      text: 'Fast current notes',
      streaming: false,
      completion: terminal === 'done' ? 'complete' : 'incomplete'
    })
  })

  it('clear invalidates before IPC and stays empty after same-stack run and cancellation', async () => {
    const view = renderAsk()
    const id = view.result.run({ mode: 'recap' })
    toto.__fireDelta({ id, text: 'Pending notes' })
    toto.cancel.mockImplementation(() => {
      toto.__fireDelta({ id, text: 'Late notes' })
      toto.__fireMeta({ id, provider: 'anthropic', tier: 'deep' })
      toto.__fireError({ id, message: 'Late error' })
      toto.__fireDone({ id })
      return Promise.resolve()
    })
    view.result.clear()
    expect(view.result.cancel()).toBeNull()
    await host.__settle()
    expect(view.result.answer).toBeNull()
  })

  it('returns an empty new-request cancellation snapshot before paint and cannot resurrect it after clear', async () => {
    const view = renderAsk()
    const id = view.result.run({ mode: 'recap', prompt: 'current meeting' })
    const snapshot = view.result.cancel()
    expect(snapshot).toMatchObject({
      id,
      text: '',
      completion: 'incomplete',
      streaming: false,
      prompt: 'current meeting'
    })
    view.result.clear()
    expect(view.result.cancel()).toBeNull()
    toto.__fireDelta({ id, text: 'Late text' })
    toto.__fireDone({ id })
    await host.__settle()
    expect(view.result.answer).toBeNull()
    expect(snapshot).toMatchObject({ id, text: '', completion: 'incomplete' })
  })

  it('late events from a replaced request cannot affect its replacement, even during cancellation IPC', async () => {
    const view = renderAsk()
    const old = view.result.run({ mode: 'recap' })
    await host.__settle()
    toto.__fireDelta({ id: old, text: 'Old notes' })
    toto.cancel.mockImplementation(() => {
      toto.__fireDelta({ id: old, text: ' contaminating tail' })
      toto.__fireDone({ id: old })
      return Promise.resolve()
    })
    const id = view.result.run({ mode: 'recap' })
    toto.__fireDelta({ id, text: 'Replacement notes' })
    toto.__fireError({ id: old, message: 'Old failure' })
    toto.__fireMeta({ id: old, provider: 'anthropic', tier: 'deep' })
    await host.__settle()
    expect(view.result.answer).toMatchObject({ id, text: 'Replacement notes', completion: 'pending', error: null })
    expect(view.result.answer?.provider).toBeUndefined()
  })

  it.each([
    'done',
    'error'
  ] as const)('does not change a settled %s outcome on later cancel or duplicate callbacks', async (terminal) => {
    const view = renderAsk()
    const id = view.result.run({ mode: 'recap' })
    await host.__settle()
    toto.__fireDelta({ id, text: 'Current notes' })
    if (terminal === 'done') toto.__fireDone({ id })
    else toto.__fireError({ id, message: 'Interrupted' })
    await host.__settle()
    const settled = view.result.answer
    expect(view.result.cancel()).toEqual(settled)
    toto.__fireDelta({ id, text: ' LATE' })
    toto.__fireMeta({ id, provider: 'anthropic', tier: 'deep' })
    toto.__fireDone({ id })
    toto.__fireError({ id, message: 'Late failure' })
    await host.__settle()
    expect(view.result.answer).toEqual(settled)
    expect(toto.cancel).not.toHaveBeenCalled()
  })
})

describe('MQA-182 — a request that produced nothing stops claiming it viewed the screen', () => {
  let toto: TotoStub

  beforeEach(() => {
    host.__reset()
    toto = installTotoStub()
  })

  it('drops the badge when the ask is rejected before any output (Private View blocks the replay)', async () => {
    const view = renderAsk()
    const id = view.result.run({ mode: 'vision', image: 'ZmFrZQ==', prompt: 'what is on my screen?' })
    await host.__settle()
    expect(view.result.answer?.usedScreen).toBe(true)

    // Main refuses the stored frame at the IPC boundary once Private View is on — nothing was sent, so
    // there is no screen-grounded answer for the badge (or the Bar's freshness chip) to describe.
    toto.__fireError({
      id,
      message: 'Private View is on — screen capture is blocked. Turn it off to let Métis see your screen.'
    })
    await host.__settle()

    expect(view.result.answer?.error).toMatch(/Private View/)
    expect(view.result.answer?.text).toBe('')
    expect(view.result.answer?.usedScreen).toBe(false)
  })

  it('keeps the badge when the stream failed AFTER real output — that answer really did view the screen', async () => {
    const view = renderAsk()
    const id = view.result.run({ mode: 'vision', image: 'ZmFrZQ==', prompt: 'read this' })
    await host.__settle()
    toto.__fireDelta({ id, text: 'The screen shows a stack trace' })
    await host.__settle()
    toto.__fireError({ id, message: 'provider dropped the connection' })
    await host.__settle()

    expect(view.result.answer?.text).toBe('The screen shows a stack trace')
    expect(view.result.answer?.usedScreen).toBe(true)
  })
})

// ─────────────────────────────────────────────────────────────────────────────────────────────────────
// G12 — the display receipt. A suggestion counts as displayed only when the renderer says it painted it.
// ─────────────────────────────────────────────────────────────────────────────────────────────────────
describe('G12 — the renderer confirms a suggestion is on screen', () => {
  let toto: TotoStub

  beforeEach(() => {
    host.__reset()
    toto = installTotoStub()
  })

  /** The rAF stand-in above is a setTimeout(0): one macrotask is one frame. */
  const nextFrame = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5))

  it('sends one receipt, for the first painted token of a suggestion, never for later tokens', async () => {
    const view = renderAsk()
    const id = view.result.run({ mode: 'suggest', prompt: 'ambient' })
    await host.__settle()
    expect(toto.reportDisplayReceipt).not.toHaveBeenCalled()
    toto.__fireDelta({ id, text: 'Try ' })
    await host.__settle()
    await nextFrame()
    toto.__fireDelta({ id, text: 'this.' })
    await host.__settle()
    await nextFrame()
    expect(toto.reportDisplayReceipt).toHaveBeenCalledTimes(1)
    expect(toto.reportDisplayReceipt).toHaveBeenCalledWith(id)
  })

  it('stays silent for every other mode', async () => {
    const view = renderAsk()
    const id = view.result.run({ mode: 'answer', prompt: 'a question' })
    await host.__settle()
    toto.__fireDelta({ id, text: 'An answer.' })
    await host.__settle()
    await nextFrame()
    expect(toto.reportDisplayReceipt).not.toHaveBeenCalled()
  })

  it('sends nothing when the suggestion was replaced before the frame painted', async () => {
    const view = renderAsk()
    const first = view.result.run({ mode: 'suggest', prompt: 'ambient' })
    await host.__settle()
    toto.__fireDelta({ id: first, text: 'Try ' })
    const second = view.result.run({ mode: 'suggest', prompt: 'newer' })
    await host.__settle()
    await nextFrame()
    expect(toto.reportDisplayReceipt).not.toHaveBeenCalledWith(first)
    expect(second).not.toBe(first)
  })

  it('never lets a failed receipt surface as an error', async () => {
    toto.reportDisplayReceipt.mockRejectedValue(new Error('synthetic ipc failure'))
    const view = renderAsk()
    const id = view.result.run({ mode: 'suggest', prompt: 'ambient' })
    await host.__settle()
    toto.__fireDelta({ id, text: 'Try this.' })
    await host.__settle()
    await nextFrame()
    expect(view.result.answer).toMatchObject({ id, text: 'Try this.' })
  })
})

// ─────────────────────────────────────────────────────────────────────────────────────────────────────
// G71 — card identity, revision and the guarded duplicate review. Synthetic text only.
// ─────────────────────────────────────────────────────────────────────────────────────────────────────
describe('G71 — suggestion card identity and duplicate review', () => {
  let toto: TotoStub

  beforeEach(() => {
    host.__reset()
    toto = installTotoStub()
  })

  const nextFrame = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 10))

  async function suggestion(view: { result: ReturnType<typeof useAsk> }, text: string, finish = true): Promise<string> {
    const id = view.result.run({ mode: 'suggest', prompt: 'ambient' })
    await host.__settle()
    toto.__fireDelta({ id, text })
    await host.__settle()
    if (finish) {
      toto.__fireDone({ id })
      await host.__settle()
    }
    return id
  }

  it('answer carries cardId equal to the ask id and a revision that increases per card', async () => {
    const view = renderAsk()
    const first = await suggestion(view, 'Synthetic card alpha')
    const firstRevision = view.result.answer?.revision
    expect(view.result.answer?.cardId).toBe(first)
    const second = await suggestion(view, 'Synthetic beta timeline risk')
    expect(view.result.answer?.cardId).toBe(second)
    expect(view.result.answer?.revision).toBeGreaterThan(firstRevision as number)
  })

  it('a duplicate suggestion is replaced by the previous suggestion after done', async () => {
    const view = renderAsk()
    const first = await suggestion(view, 'Synthetic card alpha')
    const firstRevision = view.result.answer?.revision as number
    const second = await suggestion(view, 'Synthetic card alpha')
    await nextFrame()
    await host.__settle()
    expect(view.result.answer).toMatchObject({ id: first, cardId: first, text: 'Synthetic card alpha' })
    expect(view.result.answer?.revision).toBeGreaterThan(firstRevision)
    expect(second).not.toBe(first)
  })

  it('keeps a distinct suggestion', async () => {
    const view = renderAsk()
    await suggestion(view, 'Synthetic card alpha')
    const second = await suggestion(view, 'Synthetic beta timeline risk')
    await nextFrame()
    await host.__settle()
    expect(view.result.answer).toMatchObject({ id: second, text: 'Synthetic beta timeline risk' })
    expect(toto.reportCardOutcome).toHaveBeenCalledWith(second, 'duplicate_retained')
  })

  it('clear during duplicate review keeps the card cleared', async () => {
    const view = renderAsk()
    await suggestion(view, 'Synthetic card alpha')
    const second = await suggestion(view, 'Synthetic card alpha', false)
    toto.__fireDone({ id: second })
    view.result.clear()
    await host.__settle()
    await nextFrame()
    await host.__settle()
    expect(view.result.answer).toBeNull()
    expect(toto.reportCardOutcome).not.toHaveBeenCalled()
  })

  it('answer-mode asks never enter duplicate review', async () => {
    const view = renderAsk()
    for (const text of ['Synthetic card alpha', 'Synthetic card alpha']) {
      const id = view.result.run({ mode: 'answer', prompt: 'q' })
      await host.__settle()
      toto.__fireDelta({ id, text })
      await host.__settle()
      toto.__fireDone({ id })
      await host.__settle()
    }
    await nextFrame()
    await host.__settle()
    expect(view.result.answer?.id).toBe(view.result.answer?.cardId)
    expect(toto.reportCardOutcome).not.toHaveBeenCalled()
  })

  it('display receipt is sent once per painted suggestion and not for a rollback restore', async () => {
    const view = renderAsk()
    const first = await suggestion(view, 'Synthetic card alpha')
    await nextFrame()
    const second = await suggestion(view, 'Synthetic card alpha')
    await nextFrame()
    await host.__settle()
    await nextFrame()
    expect(view.result.answer?.id).toBe(first)
    expect(toto.reportDisplayReceipt.mock.calls).toEqual([[first], [second]])
  })

  it('reportCardOutcome receives only the ask id and outcome, never card text', async () => {
    const view = renderAsk()
    await suggestion(view, 'Synthetic card alpha')
    const second = await suggestion(view, 'Synthetic card alpha')
    await nextFrame()
    await host.__settle()
    await nextFrame()
    expect(toto.reportCardOutcome.mock.calls).toEqual([[second, 'duplicate_rolled_back']])
  })
})

describe('a prepared suggestion taken over by the card slot', () => {
  let toto: TotoStub

  beforeEach(() => {
    host.__reset()
    toto = installTotoStub()
  })

  const PREPARED: AnswerState = {
    id: 'prepared-1',
    cardId: 'prepared-1',
    text: 'Synthetic card alpha',
    streaming: false,
    completion: 'complete',
    error: null,
    prompt: '',
    outputIntent: 'prepared',
    ephemeral: true
  }

  async function suggestion(view: { result: ReturnType<typeof useAsk> }, text: string): Promise<string> {
    const id = view.result.run({ mode: 'suggest', prompt: 'ambient' })
    await host.__settle()
    toto.__fireDelta({ id, text })
    toto.__fireDone({ id })
    await host.__settle()
    await new Promise((resolve) => setTimeout(resolve, 10))
    await host.__settle()
    return id
  }

  it('is the live card at once and stops the answer it replaces', async () => {
    const view = renderAsk()
    const running = view.result.run({ mode: 'suggest', outputIntent: 'ambient' })
    await host.__settle()
    view.result.adopt(PREPARED, 'direct')
    toto.__fireDelta({ id: running, text: 'late words' })
    await host.__settle()
    expect(toto.cancel).toHaveBeenCalledWith(running)
    expect(view.result.answer).toMatchObject({ ...PREPARED, outputIntent: 'direct' })
    expect(view.result.currentId()).toBeNull()
  })

  it('stays when the next suggestion says the same, and gives way to one that says something else', async () => {
    const view = renderAsk()
    view.result.adopt(PREPARED, 'direct')
    await host.__settle()
    await suggestion(view, 'Synthetic card alpha')
    expect(view.result.answer).toMatchObject({ id: 'prepared-1', text: 'Synthetic card alpha' })
    const other = await suggestion(view, 'Synthetic beta timeline risk')
    expect(view.result.answer).toMatchObject({ id: other, text: 'Synthetic beta timeline risk' })
  })

  it('goes when the person closes it', async () => {
    const view = renderAsk()
    view.result.adopt(PREPARED, 'direct')
    await host.__settle()
    view.result.clear()
    await host.__settle()
    expect(view.result.answer).toBeNull()
  })
})

describe('G54 composer attachments ride only the owner typed send', () => {
  let toto: TotoStub
  const held = (id: string): AttachmentView => ({
    id,
    name: 'notes.txt',
    kind: 'text',
    bytes: 5,
    conversationKey: 'dock',
    addedAt: 0
  })
  const attach = async (id: string): Promise<void> => {
    toto.attachDroppedFiles.mockResolvedValueOnce({ ok: true, attachments: [held(id)], rejected: [] })
    await composerAttachments.attachDropped([{ name: 'notes.txt' } as File])
  }
  const lastSent = (): Record<string, unknown> => toto.ask.mock.calls.at(-1)?.[0] as Record<string, unknown>
  const heldIds = (): string[] => composerAttachments.getSnapshot().items.map((i) => i.id)

  beforeEach(() => {
    host.__reset()
    toto = installTotoStub()
    composerAttachments.takeForSend() // the singleton outlives a test: start each one empty
  })

  it('an automatic or spoken ask leaves the attached file in the composer and sends no ids', async () => {
    const view = renderAsk()
    await attach('aaaaaaaa')
    expect(heldIds()).toEqual(['aaaaaaaa'])

    view.result.run({ mode: 'suggest', outputIntent: 'ambient' })
    await host.__settle()
    expect(lastSent()).not.toHaveProperty('attachmentIds')
    expect(heldIds()).toEqual(['aaaaaaaa'])

    view.result.run({ mode: 'answer', outputIntent: 'ambient', prompt: 'no decision yet' })
    await host.__settle()
    expect(lastSent()).not.toHaveProperty('attachmentIds')
    expect(heldIds()).toEqual(['aaaaaaaa'])

    view.result.run({ mode: 'answer', prompt: 'Call me Ada', inputOrigin: 'user-spoken-by-owner' })
    await host.__settle()
    expect(lastSent()).not.toHaveProperty('attachmentIds')
    expect(heldIds()).toEqual(['aaaaaaaa'])

    // The owner's own typed question then carries the file, once.
    view.result.run({ mode: 'answer', prompt: 'What does the file say?', inputOrigin: 'user-typed' })
    await host.__settle()
    expect(lastSent()).toMatchObject({ attachmentIds: ['aaaaaaaa'], attachmentConversationKey: 'dock' })
    expect(heldIds()).toEqual([])
  })

  it('a replay never takes a file attached after the first send', async () => {
    const view = renderAsk()
    view.result.run({ mode: 'answer', prompt: 'first', inputOrigin: 'user-typed' })
    await host.__settle()
    expect(lastSent()).not.toHaveProperty('attachmentIds')

    await attach('bbbbbbbb')
    view.result.retry()
    await host.__settle()
    expect(lastSent()).toMatchObject({ prompt: 'first', inputOrigin: 'user-typed' })
    expect(lastSent()).not.toHaveProperty('attachmentIds')
    expect(heldIds()).toEqual(['bbbbbbbb'])

    view.result.deeper()
    await host.__settle()
    expect(lastSent()).toMatchObject({ depth: 'deeper' })
    expect(lastSent()).not.toHaveProperty('attachmentIds')
    expect(heldIds()).toEqual(['bbbbbbbb'])
  })

  it('Retry resends the files its first send carried and takes nothing new from the composer', async () => {
    const view = renderAsk()
    await attach('aaaaaaaa')
    const id = view.result.run({ mode: 'answer', prompt: 'What does the file say?', inputOrigin: 'user-typed' })
    await host.__settle()
    expect(lastSent()).toMatchObject({ attachmentIds: ['aaaaaaaa'], attachmentConversationKey: 'dock' })
    expect(heldIds()).toEqual([])

    // The ask fails after main consumed the file; a second file is attached before Retry.
    toto.__fireError({ id, message: 'The provider refused the request.' })
    await host.__settle()
    await attach('bbbbbbbb')
    view.result.retry()
    await host.__settle()
    expect(lastSent()).toMatchObject({
      prompt: 'What does the file say?',
      attachmentIds: ['aaaaaaaa'],
      attachmentConversationKey: 'dock'
    })
    expect(heldIds()).toEqual(['bbbbbbbb'])

    // Go deeper is a follow-up on the conversation as it is now: it carries no file, and Retry of that send
    // replays it file-free. The second file waits for the owner's next typed question.
    view.result.deeper()
    await host.__settle()
    expect(lastSent()).toMatchObject({ depth: 'deeper' })
    expect(lastSent()).not.toHaveProperty('attachmentIds')
    view.result.retry()
    await host.__settle()
    expect(lastSent()).toMatchObject({ depth: 'deeper' })
    expect(lastSent()).not.toHaveProperty('attachmentIds')
    expect(heldIds()).toEqual(['bbbbbbbb'])
  })

  it('Retry after a completed answer resends its files too, so main can say they are gone', async () => {
    const view = renderAsk()
    await attach('cccccccc')
    const id = view.result.run({ mode: 'answer', prompt: 'Summarise the file', inputOrigin: 'user-typed' })
    await host.__settle()
    toto.__fireDone({ id })
    await host.__settle()
    view.result.retry()
    await host.__settle()
    expect(lastSent()).toMatchObject({ attachmentIds: ['cccccccc'], attachmentConversationKey: 'dock' })
    expect(heldIds()).toEqual([])
  })
})

// ─────────────────────────────────────────────────────────────────────────────────────────────────────
// Streamed text is grouped before it reaches React: each publish re-renders the app root and re-lexes the
// answer, which a 2-core PC cannot do 60 times a second.
// ─────────────────────────────────────────────────────────────────────────────────────────────────────
describe('streamed text batching', () => {
  let toto: TotoStub
  const frame = globalThis.requestAnimationFrame
  const globals = globalThis as unknown as { metisPerf?: unknown }

  beforeEach(() => {
    vi.useFakeTimers()
    // A real 60 Hz frame, so the publish rate measured here is the one a screen would see.
    globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 16) as unknown as number
    // The rate off the low tiers must not depend on the runner's core count.
    vi.stubGlobal('navigator', { hardwareConcurrency: 8, deviceMemory: 8 })
    host.__reset()
    toto = installTotoStub()
  })
  afterEach(() => {
    vi.useRealTimers()
    globalThis.requestAnimationFrame = frame
    vi.unstubAllGlobals()
    delete globals.metisPerf
  })

  async function start(tier: string): Promise<{ view: { result: ReturnType<typeof useAsk> }; id: string }> {
    globals.metisPerf = { deviceTier: tier }
    const view = renderAsk()
    const id = view.result.run({ mode: 'ask', prompt: 'q' })
    await vi.advanceTimersByTimeAsync(0)
    return { view, id }
  }

  /** 60 tokens a second for one second; returns how many different texts were published. */
  async function publishesPerSecond(tier: string): Promise<number> {
    const { view, id } = await start(tier)
    const seen = new Set<string>()
    for (let i = 0; i < 60; i++) {
      toto.__fireDelta({ id, text: `t${i} ` })
      await vi.advanceTimersByTimeAsync(1000 / 60)
      seen.add(view.result.answer?.text ?? '')
    }
    return seen.size
  }

  it.each(['low-end', 'ultra-low-end'])('publishes about 12 times a second on the %s tier', async (tier) => {
    const count = await publishesPerSecond(tier)
    expect(count).toBeGreaterThanOrEqual(10)
    expect(count).toBeLessThanOrEqual(14)
  })

  it('publishes about 30 times a second elsewhere', async () => {
    const count = await publishesPerSecond('high-end')
    expect(count).toBeGreaterThanOrEqual(20)
    expect(count).toBeLessThanOrEqual(31)
  })

  it('shows the first chunk at once', async () => {
    const { view, id } = await start('low-end')
    toto.__fireDelta({ id, text: 'First' })
    await vi.advanceTimersByTimeAsync(0)
    expect(view.result.answer?.text).toBe('First')
  })

  it.each(['done', 'stop', 'error'])('shows the exact full text at once on %s', async (end) => {
    const { view, id } = await start('low-end')
    for (const text of ['One ', 'two ', 'three']) toto.__fireDelta({ id, text })
    if (end === 'done') toto.__fireDone({ id })
    else if (end === 'error') toto.__fireError({ id, message: 'Interrupted' })
    else view.result.cancel('user')
    await vi.advanceTimersByTimeAsync(0)
    expect(view.result.answer?.text).toBe('One two three')
  })

  it('never loses or reorders a character, however the text is cut and timed', async () => {
    let seed = 7
    const random = (n: number): number => (seed = (seed * 48271) % 2147483647) % n
    const full = Array.from({ length: 400 }, (_, i) => `word${i}${i % 9 === 0 ? '\n\n' : ' '}é😀`).join('')
    const { view, id } = await start('low-end')
    for (let at = 0; at < full.length; ) {
      const size = 1 + random(40)
      toto.__fireDelta({ id, text: full.slice(at, at + size) })
      at += size
      await vi.advanceTimersByTimeAsync(random(120))
      expect(full.startsWith(view.result.answer?.text ?? '')).toBe(true)
    }
    toto.__fireDone({ id })
    await vi.advanceTimersByTimeAsync(0)
    expect(view.result.answer?.text).toBe(full)
  })
})

describe('a summary still being written when the next meeting starts', () => {
  let toto: TotoStub

  beforeEach(() => {
    host.__reset()
    toto = installTotoStub()
  })

  const leave = (view: ReturnType<typeof renderAsk>, runId: string, writes: Array<[string, string]>) =>
    beginOwnedMeetingExit(view.result.cancel, (snapshot) => {
      void persistRecapOnExit({
        action: recapPersistAction(snapshot, { ownerId: '1', runId, file: null, priorText: '' }, '1'),
        path: Promise.resolve('first.md'),
        isPersisted: () => false,
        markPersisted: () => {},
        create: async () => null,
        update: async (_path, text, status) => {
          writes.push([text, status])
          return { ok: true }
        },
        coordinator: new RecapWriteCoordinator()
      })
    })

  it('runs on and is written whole into the meeting that was left', async () => {
    const view = renderAsk()
    const writes: Array<[string, string]> = []
    const id = view.result.run({ mode: 'recap' })
    await host.__settle()
    toto.__fireDelta({ id, text: 'Title: First\nDecisions: ship' })
    leave(view, id, writes)
    view.result.run({ mode: 'answer', prompt: 'a question in the next meeting' })
    await host.__settle()
    toto.__fireDelta({ id, text: ' on Friday.' })
    toto.__fireDone({ id })
    await host.__settle()

    expect(toto.cancel).not.toHaveBeenCalled()
    expect(writes).toEqual([
      ['Title: First\n', 'incomplete'],
      ['Title: First\nDecisions: ship on Friday.', 'complete']
    ])
  })

  it('keeps every line of the earlier summary when a retry is left before its first word', async () => {
    const view = renderAsk()
    const writes: string[] = []
    const id = view.result.run({ mode: 'recap' })
    await host.__settle()
    const priorText = 'Title: Earlier\nDecisions: ship'
    beginOwnedMeetingExit(view.result.cancel, (snapshot) => {
      void persistRecapOnExit({
        action: recapPersistAction(snapshot, { ownerId: '1', runId: id, file: null, priorText }, '1'),
        path: Promise.resolve('first.md'),
        isPersisted: () => false,
        markPersisted: () => {},
        create: async () => null,
        update: async (_path, text) => {
          writes.push(text)
          return { ok: true }
        },
        coordinator: new RecapWriteCoordinator()
      })
    })
    await host.__settle()

    expect(writes).toEqual([priorText])
  })

  it('is cancelled when no save asks for it', async () => {
    const view = renderAsk()
    const id = view.result.run({ mode: 'recap' })
    await host.__settle()
    beginOwnedMeetingExit(view.result.cancel, () => {})

    expect(toto.cancel).toHaveBeenCalledExactlyOnceWith(id)
  })
})
