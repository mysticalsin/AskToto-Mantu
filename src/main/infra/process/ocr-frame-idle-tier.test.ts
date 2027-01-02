import { afterEach, describe, expect, it, vi } from 'vitest'

const hw = vi.hoisted(() => ({ cores: 2, ramBytes: 4 * 1024 ** 3 }))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return {
    ...actual,
    default: actual,
    cpus: () => Array.from({ length: hw.cores }, () => ({}) as never),
    totalmem: () => hw.ramBytes
  }
})

import { createOcrFrameParent } from './ocr-frame-parent'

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

describe('OCR helper idle release follows the device tier', () => {
  const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
  const setPlatform = (value: NodeJS.Platform): void => {
    Object.defineProperty(process, 'platform', { value, configurable: true })
  }

  afterEach(() => {
    vi.useRealTimers()
    if (realPlatform) Object.defineProperty(process, 'platform', realPlatform)
  })

  it('004-US2-AS4: a low-end Windows machine releases the helper 120 s after the last reply', async () => {
    setPlatform('win32')
    hw.cores = 4
    hw.ramBytes = 8 * 1024 ** 3
    vi.useFakeTimers()
    const { fork, state } = answeringFork()
    const parent = createOcrFrameParent({ fork })
    await parent.readText('QUJD')
    await vi.advanceTimersByTimeAsync(119_000)
    expect(state.killed).toBe(0)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(state.killed).toBe(1)
    parent.stop()
  })

  it('004-US2-AS4: a low-end darwin machine keeps the helper for 120 s', async () => {
    setPlatform('darwin')
    hw.cores = 4
    hw.ramBytes = 8 * 1024 ** 3
    vi.useFakeTimers()
    const { fork, state } = answeringFork()
    const parent = createOcrFrameParent({ fork })
    await parent.readText('QUJD')
    await vi.advanceTimersByTimeAsync(119_000)
    expect(state.killed).toBe(0)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(state.killed).toBe(1)
    parent.stop()
  })

  it('004-US2-AS4: an ultra-low-end machine releases the helper after 120 s on any platform', async () => {
    for (const platform of ['win32', 'darwin'] as const) {
      setPlatform(platform)
      hw.cores = 2
      hw.ramBytes = 4 * 1024 ** 3
      vi.useFakeTimers()
      const { fork, state } = answeringFork()
      const parent = createOcrFrameParent({ fork })
      await parent.readText('QUJD')
      await vi.advanceTimersByTimeAsync(119_000)
      expect(state.killed).toBe(0)
      await vi.advanceTimersByTimeAsync(2_000)
      expect(state.killed).toBe(1)
      parent.stop()
      vi.useRealTimers()
    }
  })

  it('004-US2-AS4: a mid-range machine keeps the helper for 120 s', async () => {
    hw.cores = 8
    hw.ramBytes = 16 * 1024 ** 3
    vi.useFakeTimers()
    const { fork, state } = answeringFork()
    const parent = createOcrFrameParent({ fork })
    await parent.readText('QUJD')
    await vi.advanceTimersByTimeAsync(119_000)
    expect(state.killed).toBe(0)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(state.killed).toBe(1)
    parent.stop()
  })
})
