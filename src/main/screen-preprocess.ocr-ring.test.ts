import { describe, expect, it } from 'vitest'
import type { ForegroundInfo, ForegroundWatcher } from './foreground-watcher'
import { NO_SCREEN_TEXT_MESSAGE } from './features/screen-ocr/empty-screen'
import { createScreenPreprocess, type ScreenPreprocessDeps } from './screen-preprocess'

function harness(over: {
  ocrText?: string | null
  ocrThrow?: { on: boolean }
  fingerprint?: () => unknown
  cropImage?: (image: string, region: { x: number; y: number; w: number; h: number }) => string | null
  onOcrImage?: (image: string) => void
  readerGates?: () => {
    batterySaver: boolean
    listenHeadroomLow: boolean
    locked: boolean
    displayAsleep: boolean
  }
  cpuSample?: () => number
} = {}) {
  let clock = 1_000_000
  let shots = 0
  let ocrCalls = 0
  let fetchCalls = 0
  let image = 'IMG'
  let current: ForegroundInfo | null = null
  const deps = {
    getScreenshot: async () => {
      shots += 1
      return {
        image,
        width: 1280,
        height: 720,
        capturedAt: clock,
        dispId: 1,
        displayMismatch: false
      }
    },
    getSettings: () => ({ backgroundScreenContext: true, localLlm: { enabled: true, modelId: 'qwen3.5-0.8b' } }),
    localReady: () => true,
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
    startWatcher: () =>
      ({ stop: () => undefined, current: () => current, healthy: () => true }) as ForegroundWatcher,
    extractScreenText: async (ocrImage: string) => {
      ocrCalls += 1
      over.onOcrImage?.(ocrImage)
      if (over.ocrThrow?.on) throw new Error('helper died')
      return over.ocrText === undefined ? 'Sample board notes for the background reader.' : over.ocrText
    },
    fetchImpl: (async () => {
      fetchCalls += 1
      return { ok: true, json: async () => ({ choices: [{ message: { content: 'vision caption' } }] }) }
    }) as unknown as typeof fetch,
    now: () => clock,
    log: () => undefined,
    ...(over.fingerprint ? { fingerprint: over.fingerprint } : {}),
    ...(over.cropImage ? { cropImage: over.cropImage } : {}),
    ...(over.readerGates ? { readerGates: over.readerGates } : {}),
    ...(over.cpuSample ? { cpuSample: over.cpuSample } : {})
  } as ScreenPreprocessDeps
  const sp = createScreenPreprocess(deps)
  sp.refresh()
  current = { windowId: 'w1', pid: 1, title: 't' }
  return {
    sp,
    advance: (ms: number) => {
      clock += ms
    },
    setImage: (next: string) => {
      image = next
    },
    shots: () => shots,
    ocrCalls: () => ocrCalls,
    fetchCalls: () => fetchCalls
  }
}

describe('background OCR ring', () => {
  it('says so plainly when OCR returns nothing and does not call a vision model', async () => {
    const h = harness({ ocrText: null })
    await h.sp._test.describeForWindow('w1')
    expect(h.fetchCalls()).toBe(0)
    expect(h.sp._test.peekCache()?.description).toBe(NO_SCREEN_TEXT_MESSAGE)
    h.sp.stop()
  })

  it('reads a changed screen again after about a second', async () => {
    const h = harness()
    await h.sp._test.describeForWindow('w1')
    h.advance(1_000)
    h.setImage('IMG_B')
    await h.sp._test.describeForWindow('w1')
    expect(h.ocrCalls()).toBe(2)
    expect(h.fetchCalls()).toBe(0)
    h.sp.stop()
  })

  it('reads the whole frame when a corner changes, so the rest of the screen stays', async () => {
    const seen: string[] = []
    let which = 0
    const prints = [
      { tiles: [{ bits: 0n, level: 8 }] },
      { tiles: [{ bits: 0b11111n, level: 8 }] }
    ]
    const h = harness({
      fingerprint: () => prints[Math.min(which, prints.length - 1)],
      cropImage: () => 'CORNER_ONLY',
      onOcrImage: (image) => seen.push(image)
    })
    await h.sp._test.describeForWindow('w1')
    which = 1
    h.advance(1_000)
    h.setImage('IMG_B')
    await h.sp._test.describeForWindow('w1')
    expect(seen).toEqual(['IMG', 'IMG_B'])
    expect(h.sp._test.peekCache()?.description).toContain('Sample board')
    h.sp.stop()
  })

  it('skips OCR when the frame fingerprint did not change, even if the bytes did', async () => {
    const h = harness({ fingerprint: () => 'same-pixels' })
    await h.sp._test.describeForWindow('w1')
    h.advance(8_000)
    h.setImage('IMG_B')
    await h.sp._test.describeForWindow('w1')
    expect(h.ocrCalls()).toBe(1)
    h.sp.stop()
  })

  it('does not capture while this process is already busy', async () => {
    const h = harness({ cpuSample: () => 70 })
    await h.sp._test.describeForWindow('w1')
    expect(h.shots()).toBe(0)
    expect(h.ocrCalls()).toBe(0)
    h.sp.stop()
  })

  it('does not capture while battery saver is on', async () => {
    const h = harness({
      readerGates: () => ({ batterySaver: true, listenHeadroomLow: false, locked: false, displayAsleep: false })
    })
    await h.sp._test.describeForWindow('w1')
    expect(h.shots()).toBe(0)
    expect(h.ocrCalls()).toBe(0)
    h.sp.stop()
  })

  it('drops the previous reading when the next frame cannot be read', async () => {
    const gate = { on: false }
    const h = harness({ ocrThrow: gate })
    await h.sp._test.describeForWindow('w1')
    expect(h.sp._test.peekCache()?.description).toContain('Sample board')
    gate.on = true
    h.advance(1_000)
    h.setImage('IMG_B')
    await h.sp._test.describeForWindow('w1')
    expect(h.sp._test.peekCache()).toBeNull()
    expect(h.sp.recent()).toEqual([])
    h.sp.stop()
  })

  it('reads the same frame again after a thrown OCR instead of caching a blank', async () => {
    const gate = { on: true }
    const h = harness({ ocrThrow: gate })
    await h.sp._test.describeForWindow('w1')
    expect(h.sp._test.peekCache()).toBeNull()
    expect(h.ocrCalls()).toBe(1)
    gate.on = false
    h.advance(1_000)
    await h.sp._test.describeForWindow('w1')
    expect(h.ocrCalls()).toBe(2)
    expect(h.sp._test.peekCache()?.description).toContain('Sample board')
    h.sp.stop()
  })

  it('serves the latest text from the ring', async () => {
    const h = harness()
    await h.sp._test.describeForWindow('w1')
    const recent = (h.sp as { recent?: () => { text: string }[] }).recent
    expect(typeof recent).toBe('function')
    expect(recent?.().some((entry) => entry.text.includes('Sample board'))).toBe(true)
    const started = performance.now()
    expect(h.sp.currentFreshContext()?.description).toContain('Sample board')
    expect(performance.now() - started).toBeLessThan(300)
    h.sp.stop()
  })
})
