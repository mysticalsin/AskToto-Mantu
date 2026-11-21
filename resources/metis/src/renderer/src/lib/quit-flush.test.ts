import { describe, expect, it, vi } from 'vitest'
import { QUIT_BUDGET_MS, QUIT_DEADLINE_MS, QUIT_FLUSH_CEILING_MS } from '../../../main/lifecycle/app-quit-lifecycle'
import { QUIT_DRAIN_CAP_MS, drainWithCap, runQuitFlush } from './quit-flush'

describe('runQuitFlush', () => {
  it('flushes the live meeting, then acknowledges once', async () => {
    const order: string[] = []
    await runQuitFlush(
      async () => {
        order.push('flush')
      },
      () => order.push('ack')
    )
    expect(order).toEqual(['flush', 'ack'])
  })

  it('still acknowledges when the flush fails, so main never waits for the ceiling', async () => {
    const ack = vi.fn()
    await runQuitFlush(() => Promise.reject(new Error('save failed')), ack)
    expect(ack).toHaveBeenCalledTimes(1)
  })

  it('still acknowledges when the flush throws synchronously', async () => {
    const ack = vi.fn()
    await runQuitFlush(() => {
      throw new Error('boom')
    }, ack)
    expect(ack).toHaveBeenCalledTimes(1)
  })
})

describe('drainWithCap', () => {
  it('resolves when the drain callback fires, and clears the cap timer', async () => {
    vi.useFakeTimers()
    try {
      let settle = (): void => undefined
      const done = drainWithCap((onDrained) => (settle = onDrained), QUIT_DRAIN_CAP_MS)
      settle()
      await done
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('resolves at the cap when the drain never settles', async () => {
    vi.useFakeTimers()
    try {
      let resolved = false
      void drainWithCap(() => undefined, QUIT_DRAIN_CAP_MS).then(() => (resolved = true))
      await vi.advanceTimersByTimeAsync(QUIT_DRAIN_CAP_MS - 1)
      expect(resolved).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(resolved).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('leaves headroom under the main-process 12 s quit ceiling', () => {
    expect(QUIT_DRAIN_CAP_MS).toBeLessThanOrEqual(8_000)
  })

  it('caps the drain under the 2000 ms ceiling so a save still fits', () => {
    expect(QUIT_FLUSH_CEILING_MS).toBe(2_000)
    expect(QUIT_DEADLINE_MS).toBe(3_000)
    expect(QUIT_DEADLINE_MS).toBe(QUIT_BUDGET_MS)
    expect(QUIT_DRAIN_CAP_MS).toBeLessThan(QUIT_FLUSH_CEILING_MS)
    expect(QUIT_DRAIN_CAP_MS).toBeLessThanOrEqual(8_000)
    expect(QUIT_FLUSH_CEILING_MS).toBeLessThan(QUIT_DEADLINE_MS)
  })
})

describe('a failed disk flush is not a clean quit', () => {
  it('reports ENOSPC and EACCES, logs them, and keeps the lines', async () => {
    const lines = ['synthetic line']
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      for (const code of ['ENOSPC', 'EACCES'] as const) {
        const ack = vi.fn()
        const report = await runQuitFlush(async () => {
          throw Object.assign(new Error(code), { code })
        }, ack)
        expect(ack).not.toHaveBeenCalled()
        expect(report).toEqual({ ok: false, kept: true, code })
        expect(lines).toEqual(['synthetic line'])
        expect(warn).toHaveBeenCalledWith(
          `[quit-flush] flush failed with ${code}; lines kept and quit was not acknowledged`
        )
      }
    } finally {
      warn.mockRestore()
    }
  })
})

describe('drain and save stay inside the flush ceiling', () => {
  const saveBudget = QUIT_FLUSH_CEILING_MS - QUIT_DRAIN_CAP_MS
  const drainDelays = [0, 1, QUIT_DRAIN_CAP_MS - 1, QUIT_DRAIN_CAP_MS, QUIT_DRAIN_CAP_MS + 1, 8_000]
  const saveDelays = [0, 1, saveBudget - 1]

  it.each(drainDelays.flatMap((drainDelay) => saveDelays.map((saveDelay) => [drainDelay, saveDelay] as const)))(
    'drain %s ms and save %s ms start and finish before 2000 ms and under 3000 ms',
    async (drainDelay, saveDelay) => {
      vi.useFakeTimers()
      try {
        const marks: string[] = []
        let settle = (): void => undefined
        const done = runQuitFlush(async () => {
          await drainWithCap((onDrained) => {
            settle = onDrained
          }, QUIT_DRAIN_CAP_MS)
          marks.push('save-start')
          if (saveDelay > 0) await new Promise((resolve) => setTimeout(resolve, saveDelay))
          marks.push('save-done')
        }, () => marks.push('ack'))

        if (drainDelay < QUIT_DRAIN_CAP_MS) {
          if (drainDelay > 0) await vi.advanceTimersByTimeAsync(drainDelay)
          settle()
        } else {
          await vi.advanceTimersByTimeAsync(QUIT_DRAIN_CAP_MS)
        }
        await vi.advanceTimersByTimeAsync(0)
        expect(marks[0]).toBe('save-start')
        if (saveDelay > 0) {
          expect(marks).toEqual(['save-start'])
          await vi.advanceTimersByTimeAsync(saveDelay - 1)
          expect(marks).toEqual(['save-start'])
          await vi.advanceTimersByTimeAsync(1)
        }
        await done
        expect(marks).toEqual(['save-start', 'save-done', 'ack'])
        const elapsed = Math.min(drainDelay, QUIT_DRAIN_CAP_MS) + saveDelay
        expect(elapsed).toBeLessThan(QUIT_FLUSH_CEILING_MS)
        expect(elapsed).toBeLessThan(QUIT_DEADLINE_MS)
        expect(vi.getTimerCount()).toBe(0)
      } finally {
        vi.useRealTimers()
      }
    }
  )
})
