import { describe, expect, it, vi } from 'vitest'
import { MIC_LEVEL_TEST_BUDGET_MS, runMicLevelTest, type MicLevelTestDeps } from './mic-level-test'

function fakes(peaks: number[], over: Partial<MicLevelTestDeps> = {}) {
  let clock = 0
  let polls = 0
  const track = { stop: vi.fn() }
  const release = vi.fn(async () => undefined)
  const close = vi.fn()
  const deps: MicLevelTestDeps = {
    open: vi.fn(async () => ({ stream: { getTracks: () => [track] } as unknown as MediaStream, release })),
    createProbe: () => ({ peak: () => peaks[Math.min(polls++, peaks.length - 1)] ?? 0, close }),
    wait: async (ms) => void (clock += ms),
    now: () => clock,
    ...over
  }
  return { deps, track, release, close, elapsed: () => clock }
}

describe('runMicLevelTest', () => {
  it('hears a level, reads for three seconds, and releases everything', async () => {
    const f = fakes([0, 0.2, 0])
    expect(await runMicLevelTest(f.deps)).toBe('heard')
    expect(f.elapsed()).toBeGreaterThanOrEqual(MIC_LEVEL_TEST_BUDGET_MS)
    expect(f.track.stop).toHaveBeenCalled()
    expect(f.release).toHaveBeenCalled()
    expect(f.close).toHaveBeenCalled()
  })
  it('reports silence when the microphone opened but stayed quiet', async () => {
    expect(await runMicLevelTest(fakes([0]).deps)).toBe('silent')
  })
  it('reports blocked when it cannot be opened, and releases nothing it never held', async () => {
    const f = fakes([0], { open: vi.fn(async () => { throw new Error('denied') }) })
    expect(await runMicLevelTest(f.deps)).toBe('blocked')
    expect(f.release).not.toHaveBeenCalled()
  })
})
