import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// A 2-core 4 GB PC, whatever the runner is.
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return {
    ...actual,
    cpus: () => Array.from({ length: 2 }, () => ({ model: 'test', speed: 1600, times: {} })),
    totalmem: () => 4 * 1024 ** 3
  }
})

import { createScreenPreprocess, type ScreenPreprocessDeps } from './screen-preprocess'

function harness(over: Partial<ScreenPreprocessDeps> = {}) {
  const state = { image: 'IMG_A', text: 'Roadmap for the Northwind review', window: 'w1' }
  let shots = 0
  let change: (info: { windowId: string; pid: number; title: string }) => void = () => {}
  const front = () => ({ windowId: state.window, pid: 1, title: 't' })
  const sp = createScreenPreprocess({
    getScreenshot: async () => {
      shots += 1
      return { image: state.image, width: 1280, height: 800, capturedAt: Date.now(), dispId: 1, displayMismatch: false }
    },
    getSettings: () => ({ backgroundScreenContext: true, localLlm: { enabled: false, modelId: 'm' } }),
    localReady: () => false,
    authorized: () => true,
    currentDisplayId: () => 1,
    privateViewOn: () => false,
    appHidden: () => false,
    extractScreenText: async () => state.text,
    startWatcher: (onChange: typeof change) => {
      change = onChange
      return { stop: () => {}, current: front, healthy: () => true }
    },
    ...over
  } as unknown as ScreenPreprocessDeps)
  return {
    sp,
    state,
    shots: () => shots,
    switchTo: (windowId: string) => {
      state.window = windowId
      change(front())
    }
  }
}

describe('background screen reading on a weak PC', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('doubles the wait while the screen is unchanged, up to 60s', async () => {
    const h = harness()
    h.sp.refresh()
    await vi.advanceTimersByTimeAsync(300_000)
    expect(h.shots()).toBeLessThanOrEqual(8)
    const before = h.shots()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(h.shots() - before).toBe(2)
    h.sp.stop()
  })

  it('reads at once on a window change and returns to the base wait', async () => {
    const h = harness()
    h.sp.refresh()
    await vi.advanceTimersByTimeAsync(300_000)
    const before = h.shots()
    h.state.image = 'IMG_B'
    h.state.text = 'Calendar for Contoso'
    h.switchTo('w2')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(h.sp.currentFreshContext()?.description).toBe('Calendar for Contoso')
    await vi.advanceTimersByTimeAsync(24_000)
    expect(h.shots() - before).toBeGreaterThanOrEqual(2)
    h.sp.stop()
  })

  it('does not answer an ask from a reading older than the base wait once it has backed off', async () => {
    const h = harness()
    h.sp.refresh()
    await vi.advanceTimersByTimeAsync(0)
    // Step to the first look of the 60s wait.
    while (h.shots() < 4) await vi.advanceTimersByTimeAsync(1_000)
    const shots = h.shots()
    await vi.advanceTimersByTimeAsync(21_000)
    expect(h.shots()).toBe(shots)
    expect(h.sp.currentFreshContext()).toBeNull()
    h.sp.stop()
  })

  it('does not answer from text older than the base wait after the first unchanged look', async () => {
    const h = harness()
    h.sp.refresh()
    await vi.advanceTimersByTimeAsync(0)
    while (h.shots() < 2) await vi.advanceTimersByTimeAsync(1_000)
    await vi.advanceTimersByTimeAsync(21_000)
    expect(h.shots()).toBe(2)
    expect(h.sp.currentFreshContext()).toBeNull()
    h.sp.stop()
  })

  it('still answers from the held text inside the base wait, without a capture for the ask', async () => {
    const h = harness()
    h.sp.refresh()
    await vi.advanceTimersByTimeAsync(0)
    while (h.shots() < 2) await vi.advanceTimersByTimeAsync(1_000)
    await vi.advanceTimersByTimeAsync(18_000)
    expect(h.sp.currentFreshContext()?.description).toBe('Roadmap for the Northwind review')
    expect(h.shots()).toBe(2)
    h.sp.stop()
  })

  it('still looks now and then on a PC that never stops being busy', async () => {
    const h = harness({ cpuSample: () => 90 })
    h.sp.refresh()
    await vi.advanceTimersByTimeAsync(50_000)
    expect(h.shots()).toBe(0)
    await vi.advanceTimersByTimeAsync(250_000)
    expect(h.shots()).toBeGreaterThanOrEqual(2)
    expect(h.shots()).toBeLessThanOrEqual(5)
    h.sp.stop()
  })
})
