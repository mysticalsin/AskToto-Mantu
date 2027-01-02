import { afterEach, describe, expect, it, vi } from 'vitest'
import { createOcrFrameParent } from './ocr-frame-parent'

/** A helper that answers every request at once, and records its own end. */
function answeringFork() {
  const state = { forks: 0, killed: 0 }
  const fork = () => {
    state.forks += 1
    let onMessage: ((message: unknown) => void) | null = null
    return {
      postMessage(message: unknown) {
        const id = (message as { id: string }).id
        queueMicrotask(() => onMessage?.({ id, type: 'result', flat: 'ok' }))
      },
      on(event: 'message' | 'exit', listener: (payload: unknown) => void) {
        if (event === 'message') onMessage = listener
      },
      kill() {
        state.killed += 1
      }
    }
  }
  return { fork, state }
}

describe('OCR frame helper stays warm while reads come, and goes away when they stop', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('reads every few seconds reuse one warm helper: no per-frame process start', async () => {
    vi.useFakeTimers()
    const { fork, state } = answeringFork()
    const parent = createOcrFrameParent({ fork, idleMs: 120_000 })
    for (let n = 0; n < 40; n++) {
      await expect(parent.readText('QUJD')).resolves.toBe('ok')
      await vi.advanceTimersByTimeAsync(6_000)
    }
    expect(state.forks).toBe(1)
    expect(state.killed).toBe(0)
    parent.stop()
  })

  it('an idle helper (screen context off, locked or asleep) is released, and the next read starts a fresh one', async () => {
    vi.useFakeTimers()
    const { fork, state } = answeringFork()
    const parent = createOcrFrameParent({ fork, idleMs: 120_000 })
    await parent.readText('QUJD')
    await vi.advanceTimersByTimeAsync(119_000)
    expect(state.killed).toBe(0)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(state.killed).toBe(1)
    // An idle release is not a crash: the next read starts at once, with no restart backoff.
    await expect(parent.readText('QUJD')).resolves.toBe('ok')
    expect(state.forks).toBe(2)
    parent.stop()
  })

  it('rest() releases it at once, and the next read starts a fresh one with no backoff', async () => {
    vi.useFakeTimers()
    const { fork, state } = answeringFork()
    const parent = createOcrFrameParent({ fork, idleMs: 120_000 })
    parent.rest()
    expect(state).toEqual({ forks: 0, killed: 0 })
    await parent.readText('QUJD')
    parent.rest()
    expect(state.killed).toBe(1)
    await vi.advanceTimersByTimeAsync(130_000)
    expect(state.killed).toBe(1)
    await expect(parent.readText('QUJD')).resolves.toBe('ok')
    expect(state.forks).toBe(2)
    parent.stop()
  })

  it('rest() during a read is kept: the helper goes once that read and its second pass are through', async () => {
    vi.useFakeTimers()
    const { fork, state } = answeringFork()
    const parent = createOcrFrameParent({ fork, idleMs: 120_000 })
    const running = parent.readText('QUJD')
    parent.rest()
    await expect(running).resolves.toBe('ok')
    await expect(parent.readText('QUJD')).resolves.toBe('ok')
    expect(state).toEqual({ forks: 1, killed: 0 })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(state).toEqual({ forks: 1, killed: 1 })
    // Nobody asked the next helper to rest: it has the normal idle time.
    await expect(parent.readText('QUJD')).resolves.toBe('ok')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(state).toEqual({ forks: 2, killed: 1 })
    parent.stop()
  })

  it('a read still in flight is never cut by the idle release', async () => {
    vi.useFakeTimers()
    const helper: { onMessage: ((message: unknown) => void) | null; lastId: string; killed: number } = {
      onMessage: null,
      lastId: '',
      killed: 0
    }
    const parent = createOcrFrameParent({
      idleMs: 1_000,
      hangMs: 60_000,
      fork: () => ({
        postMessage(message: unknown) {
          helper.lastId = (message as { id: string }).id
        },
        on(event: 'message' | 'exit', listener: (payload: unknown) => void) {
          if (event === 'message') helper.onMessage = listener
        },
        kill() {
          helper.killed += 1
        }
      })
    })
    const pending = parent.readText('QUJD')
    await vi.advanceTimersByTimeAsync(5_000)
    parent.rest()
    expect(helper.killed).toBe(0)
    helper.onMessage?.({ id: helper.lastId, type: 'result', flat: 'late but fine' })
    await expect(pending).resolves.toBe('late but fine')
    parent.stop()
  })
})
