import { describe, expect, it, vi } from 'vitest'
import { createBrainRefresh } from './brain-refresh'

/** One macrotask: every promise hop queued before it has run. */
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

describe('dashboard refresh: calls made while a read is in flight', () => {
  it('serves a call that arrives before the read starts with that same read', async () => {
    const read = vi.fn(async () => 1)
    const refresh = createBrainRefresh(read, vi.fn(), vi.fn(), vi.fn())
    const first = refresh()
    const second = refresh()
    expect(second).toBe(first)
    await Promise.all([first, second])
    await tick()
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('gives a call made while a read is in flight exactly one more read, started after that read ends', async () => {
    const gates: Array<(value: number) => void> = []
    const read = vi.fn(
      () =>
        new Promise<number>((resolve) => {
          gates.push(resolve)
        })
    )
    const apply = vi.fn()
    const onSettled = vi.fn()
    const refresh = createBrainRefresh(read, apply, vi.fn(), onSettled)
    const first = refresh()
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1))
    const second = refresh()
    const third = refresh()
    let secondSettled = false
    void second.then(() => {
      secondSettled = true
    })
    await tick()
    expect(read).toHaveBeenCalledTimes(1)
    gates[0](1)
    await expect(first).resolves.toEqual({ ok: true })
    await tick()
    expect(read).toHaveBeenCalledTimes(2)
    expect(apply.mock.calls).toEqual([[1]])
    expect(secondSettled).toBe(false)
    gates[1](2)
    await expect(second).resolves.toEqual({ ok: true })
    await expect(third).resolves.toEqual({ ok: true })
    expect(apply.mock.calls).toEqual([[1], [2]])
    await tick()
    expect(read).toHaveBeenCalledTimes(2)
    expect(onSettled).toHaveBeenCalledTimes(2)
  })

  it('runs the queued read even when the read in flight fails', async () => {
    let rejectFirst!: (error: unknown) => void
    const read = vi
      .fn<() => Promise<number>>()
      .mockImplementationOnce(
        () =>
          new Promise<number>((_, reject) => {
            rejectFirst = reject
          })
      )
      .mockResolvedValueOnce(7)
    const apply = vi.fn()
    const onFailure = vi.fn()
    const refresh = createBrainRefresh(read, apply, onFailure, vi.fn())
    const first = refresh()
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1))
    const second = refresh()
    rejectFirst(new Error('read failed'))
    await expect(first).resolves.toEqual({ ok: false })
    await expect(second).resolves.toEqual({ ok: true })
    expect(apply.mock.calls).toEqual([[7]])
    expect(onFailure).toHaveBeenCalledTimes(1)
  })

  it('never overlaps reads: a call between the two reads joins the queued one', async () => {
    const gates: Array<(value: number) => void> = []
    const read = vi.fn(
      () =>
        new Promise<number>((resolve) => {
          gates.push(resolve)
        })
    )
    const refresh = createBrainRefresh(read, vi.fn(), vi.fn(), vi.fn())
    const first = refresh()
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1))
    let late: Promise<{ ok: boolean }> | undefined
    // Registered before the queued read, so it runs first once the read in flight ends.
    void first.then(() => {
      late = refresh()
    })
    const second = refresh()
    gates[0](1)
    await first
    await tick()
    expect(read).toHaveBeenCalledTimes(2)
    expect(late).toBe(second)
    gates[1](2)
    await second
    await tick()
    expect(read).toHaveBeenCalledTimes(2)
  })
})
