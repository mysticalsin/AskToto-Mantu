import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ForegroundInfo, ForegroundWatcher } from './foreground-watcher'
import type { FramePrint } from './features/screen-ocr/frame-fingerprint'
import { createScreenPreprocess, type ScreenPreprocessDeps } from './screen-preprocess'

// Counts every exact hash of a frame. The perceptual print is the change check: an unchanged frame is not hashed.
const counter = vi.hoisted(() => ({ fnv: 0 }))
vi.mock('./features/screen-ocr/frame-fingerprint', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./features/screen-ocr/frame-fingerprint')>()
  return {
    ...actual,
    fnv1a: (text: string) => {
      counter.fnv += 1
      return actual.fnv1a(text)
    }
  }
})

/** 16 tiles. `flip` sets that many low bits in tile 0: under 5 is a caret blink, 5 or more is a real edit. */
function print(flip = 0, level = 8): FramePrint {
  const tiles = Array.from({ length: 16 }, () => ({ bits: 0xf0f0n, level }))
  tiles[0] = { bits: 0xf0f0n ^ ((1n << BigInt(flip)) - 1n), level }
  return { tiles }
}

/** About the size of a 1280 px q72 JPEG in base64. */
const jpegOf = (n: number): string => `/9j/${'Q'.repeat(240_000)}${n}`

function harness() {
  let clock = 2_000_000
  let ocrCalls = 0
  let fingerprintCalls = 0
  let shot = { image: jpegOf(0), print: print() }
  let current: ForegroundInfo | null = null
  const deps = {
    getScreenshot: async () => ({
      image: shot.image,
      print: shot.print,
      width: 1280,
      height: 720,
      capturedAt: clock,
      dispId: 1,
      displayMismatch: false
    }),
    getSettings: () => ({ backgroundScreenContext: true, localLlm: { enabled: false, modelId: 'none' } }),
    localReady: () => false,
    authorized: () => true,
    currentDisplayId: () => 1,
    privateViewOn: () => false,
    ensureLocalRuntimeStarted: async () => undefined,
    runtime: {
      baseURL: () => 'http://127.0.0.1:9/v1',
      sessionKey: () => 'k',
      markActivity: () => undefined,
      beginStream: () => undefined,
      endStream: () => undefined,
      activeStreams: () => 0
    },
    startWatcher: () => ({ stop: () => undefined, current: () => current, healthy: () => true }) as ForegroundWatcher,
    extractScreenText: async () => {
      ocrCalls += 1
      return `Quarterly roadmap review, read ${ocrCalls}`
    },
    fingerprint: () => {
      fingerprintCalls += 1
      return null
    },
    now: () => clock,
    log: () => undefined
  } as ScreenPreprocessDeps
  const sp = createScreenPreprocess(deps)
  sp.refresh()
  current = { windowId: 'w1', pid: 1, title: 't' }
  return {
    sp,
    advance: (ms: number) => {
      clock += ms
    },
    setShot: (next: { image: string; print: FramePrint }) => {
      shot = next
    },
    ocrCalls: () => ocrCalls,
    fingerprintCalls: () => fingerprintCalls
  }
}

describe('perceptual dedup before OCR', () => {
  afterEach(() => {
    counter.fnv = 0
  })

  it('a caret blink or a ticking clock changes the JPEG bytes but neither hashes the frame nor reads it again', async () => {
    const h = harness()
    await h.sp._test.describeForWindow('w1')
    expect(h.ocrCalls()).toBe(1)
    const afterFirstRead = counter.fnv
    for (let n = 1; n <= 30; n++) {
      h.advance(6_000)
      h.setShot({ image: jpegOf(n), print: print(n % 4) })
      expect(await h.sp._test.describeForWindow('w1')).toBe('unchanged')
    }
    expect(h.ocrCalls()).toBe(1)
    // Before: every idle tick ran FNV-1a over ~240 KB of base64 on the main thread (30 hashes here).
    expect(counter.fnv - afterFirstRead).toBe(0)
    // The capture already carried its print, so no second fingerprint round trip to the frame helper.
    expect(h.fingerprintCalls()).toBe(0)
    h.sp.stop()
  })

  it('a real edit (5 or more bits in a tile) still reads the new frame', async () => {
    const h = harness()
    await h.sp._test.describeForWindow('w1')
    h.advance(6_000)
    h.setShot({ image: jpegOf(1), print: print(6) })
    expect(await h.sp._test.describeForWindow('w1')).toBe('updated')
    expect(h.ocrCalls()).toBe(2)
    expect(h.sp.currentFreshContext()?.description).toContain('read 2')
    h.sp.stop()
  })

  it('a tile that goes dark with flat bits still reads again', async () => {
    const h = harness()
    await h.sp._test.describeForWindow('w1')
    h.advance(6_000)
    h.setShot({ image: jpegOf(1), print: print(0, 2) })
    expect(await h.sp._test.describeForWindow('w1')).toBe('updated')
    expect(h.ocrCalls()).toBe(2)
    h.sp.stop()
  })

  it('unchanged ticks keep serving the text of the frame that was read', async () => {
    const h = harness()
    await h.sp._test.describeForWindow('w1')
    h.advance(6_000)
    h.setShot({ image: jpegOf(1), print: print(2) })
    await h.sp._test.describeForWindow('w1')
    expect(h.sp.currentFreshContext()?.description).toBe('Quarterly roadmap review, read 1')
    expect(h.sp.recent()).toHaveLength(1)
    h.sp.stop()
  })
})

describe('preloaded screen context is an instant cache hit', () => {
  it('serves preloaded text in well under a millisecond, with no capture and no OCR', async () => {
    const h = harness()
    await h.sp._test.describeForWindow('w1')
    const reads = h.ocrCalls()
    const N = 2_000
    let served = 0
    const started = performance.now()
    for (let n = 0; n < N; n++) if (h.sp.currentFreshContext()) served += 1
    const perCallMs = (performance.now() - started) / N
    expect(served).toBe(N)
    expect(perCallMs).toBeLessThan(1)
    expect(h.ocrCalls()).toBe(reads)
    h.sp.stop()
  })
})
