import { describe, expect, it, vi } from 'vitest'
import { readModuleSource } from '../test-helpers/module-source'
import type { ForegroundInfo } from './foreground-watcher'
import { createScreenPreprocess, type ScreenPreprocessDeps } from './screen-preprocess'

// A PC that does not back off, whatever the runner is: a weak one looks less often, so it holds text for less
// (screen-preprocess.weak-pc.test.ts).
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return {
    ...actual,
    cpus: () => Array.from({ length: 8 }, () => ({ model: 'test', speed: 2400, times: {} })),
    totalmem: () => 16 * 1024 ** 3
  }
})

function makeHarness(advertisedRamGB?: number, ocr = false, platform: NodeJS.Platform = 'darwin') {
  let clock = 1_000_000
  const state = {
    image: 'IMG_A',
    describeBody: 'A code editor with an error panel.' as string | null,
    ramGB: advertisedRamGB ?? 16,
    shotError: null as string | null,
    whileCapturing: null as (() => void) | null,
    streams: 0,
    gates: {
      batterySaver: false,
      listenHeadroomLow: false,
      locked: false,
      displayAsleep: false
    }
  }
  let shots = 0
  let reads = 0
  let currentWin: ForegroundInfo | null = null
  const deps = {
    getScreenshot: async () => {
      if (state.shotError) throw new Error(state.shotError)
      shots += 1
      state.whileCapturing?.()
      return {
        image: state.image,
        width: 1280,
        height: 800,
        capturedAt: clock,
        dispId: 1,
        displayMismatch: false
      }
    },
    getSettings: () => ({
      backgroundScreenContext: true,
      localLlm: { enabled: true, modelId: 'qwen3.5-0.8b' }
    }),
    localReady: () => true,
    authorized: () => true,
    currentDisplayId: () => 1,
    privateViewOn: () => false,
    ensureLocalRuntimeStarted: async () => {},
    runtime: {
      baseURL: () => 'http://127.0.0.1:9/v1',
      sessionKey: () => 'sk-test',
      markActivity: () => {},
      beginStream: () => {},
      endStream: () => {},
      activeStreams: () => state.streams
    },
    startWatcher: () => ({ stop: () => {}, current: () => currentWin, healthy: () => true }),
    fetchImpl: async () => {
      reads += 1
      return {
        ok: true,
        json: async () => ({ choices: [{ message: { content: state.describeBody } }] })
      } as Response
    },
    now: () => clock,
    log: () => {},
    audit: () => {},
    platform,
    readerGates: () => state.gates
  } as ScreenPreprocessDeps
  if (ocr) {
    deps.extractScreenText = async () => {
      reads += 1
      return state.describeBody
    }
  }
  if (advertisedRamGB !== undefined) {
    ;(deps as { advertisedRamGB?: () => number }).advertisedRamGB = () => state.ramGB
  }
  return {
    sp: createScreenPreprocess(deps),
    state,
    advance: (ms: number) => {
      clock += ms
    },
    setWindow: (windowId: string) => {
      currentWin = { windowId, pid: 1, title: 't' }
    },
    shots: () => shots,
    reads: () => reads
  }
}

function tickOf(h: ReturnType<typeof makeHarness>): () => Promise<void> {
  const tick = (h.sp._test as { onRefreshTick?: () => Promise<void> }).onRefreshTick
  if (typeof tick !== 'function') throw new Error('missing refresh tick')
  return tick
}

describe('createScreenPreprocess — a static screen stops being captured every tick', () => {
  it('the refresh tick asks the shared hold for how long to wait', () => {
    const src = readModuleSource(__dirname, './screen-preprocess').text
    expect(src).toMatch(/staticScreenHoldMs\(/)
    expect(src).not.toMatch(/if \(now\(\) < holdUntil\) return/)
    expect(src).toMatch(/holdUntil \+ CONTEXT_TTL_MS/)
  })

  it('a meeting that begins during the screenshot stops that look, and the screen is read once it is over', async () => {
    const h = makeHarness(16, true)
    h.sp.refresh()
    h.setWindow('w1')
    const tick = tickOf(h)
    const listening = (on: boolean): void => {
      h.state.gates = { ...h.state.gates, listenHeadroomLow: on }
    }
    h.state.whileCapturing = () => listening(true)
    await tick()
    expect([h.shots(), h.reads()]).toEqual([1, 0])
    h.state.whileCapturing = null
    listening(false)
    await tick()
    expect([h.shots(), h.reads()]).toEqual([2, 1])
  })

  it('hashes every 6s and does not read again while the picture is unchanged', async () => {
    const h = makeHarness(16, true)
    h.sp.refresh()
    h.setWindow('w1')
    const tick = tickOf(h)
    await tick()
    expect(h.shots()).toBe(1)
    expect(h.reads()).toBe(1)
    for (let i = 0; i < 8; i++) {
      h.advance(6_000)
      await tick()
    }
    expect(h.shots()).toBe(9)
    expect(h.reads()).toBe(1)
  })

  it('does not run a full vision read on an unchanged frame', async () => {
    const h = makeHarness(undefined, true)
    h.sp.refresh()
    h.setWindow('w1')
    const tick = tickOf(h)
    await tick()
    expect(h.reads()).toBe(1)
    for (let i = 0; i < 8; i++) {
      h.advance(6_000)
      await tick()
    }
    expect(h.shots()).toBe(9)
    expect(h.reads()).toBe(1)
  })

  it('describes a changed screen within 6s during a long static period', async () => {
    for (const ram of [8, 16]) {
      const h = makeHarness(ram, true)
      h.sp.refresh()
      h.setWindow('w1')
      const tick = tickOf(h)
      await tick()
      for (let i = 0; i < 8; i++) {
        h.advance(6_000)
        await tick()
      }
      const reads = h.reads()
      h.state.image = 'IMG_B'
      h.state.describeBody = 'A calendar.'
      h.advance(6_000)
      await tick()
      expect(h.sp.currentFreshContext()?.description).toBe('A calendar.')
      expect(h.reads()).toBe(reads + 1)
    }
  })

  it('keeps the description for the whole hold, past the 12s cache TTL', async () => {
    const h = makeHarness(undefined, true)
    h.sp.refresh()
    h.setWindow('w1')
    const tick = tickOf(h)
    await tick()
    h.advance(6_000)
    await tick()
    expect(h.sp.currentFreshContext()?.description).toBe('A code editor with an error panel.')
    h.advance(13_000)
    expect(h.sp.currentFreshContext()?.description).toBe('A code editor with an error panel.')
    h.advance(12_000)
    expect(h.sp.currentFreshContext()).toBeNull()
  })

  it('guard: a failed tick still serves a description younger than 12s', async () => {
    const h = makeHarness(undefined, true)
    h.sp.refresh()
    h.setWindow('w1')
    const tick = tickOf(h)
    await tick()
    h.state.shotError = 'capture timed out'
    h.advance(6_000)
    await tick()
    expect(h.sp.currentFreshContext()?.description).toBe('A code editor with an error panel.')
  })

  it('a hash-gap tick leaves a hold covering text older than 12s', async () => {
    const h = makeHarness(undefined, true)
    h.sp.refresh()
    h.setWindow('w1')
    const tick = tickOf(h)
    await tick()
    h.advance(6_000)
    await tick()
    h.advance(1_000)
    await tick()
    h.advance(13_000)
    expect(h.sp.currentFreshContext()?.description).toBe('A code editor with an error panel.')
  })

  it('drops text older than 12s after a failed or skipped capture tick', async () => {
    for (const platform of ['darwin', 'win32', 'linux'] as const) {
      for (const mode of ['fail', 'skip'] as const) {
        const h = makeHarness(undefined, true, platform)
        h.sp.refresh()
        h.setWindow('w1')
        const tick = tickOf(h)
        await tick()
        h.advance(6_000)
        await tick()
        h.advance(13_000)
        expect(h.sp.currentFreshContext()?.description).toBe('A code editor with an error panel.')
        if (mode === 'fail') h.state.shotError = 'capture timed out'
        else h.state.gates.locked = true
        h.advance(6_000)
        await tick()
        expect(h.sp.currentFreshContext(), `${platform} ${mode}`).toBeNull()
      }
    }
  })
})
