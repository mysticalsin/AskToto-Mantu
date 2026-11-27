import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { fnv1a, createScreenPreprocess, type ScreenPreprocessDeps } from '../../screen-preprocess'
import { frameDigest, OCR_WATCH_INTERVAL_MS } from './ocr-watch'
import type { ForegroundInfo } from '../../foreground-watcher'

/**
 * The watch is the background reader's OCR tick. Same capture (`getScreenshot('bg-screen')`), short interval,
 * unchanged frames skipped, Private View and a closed screen gate capture nothing.
 */

function harness() {
  let clock = 1_000_000
  const state = {
    image: 'IMG_A',
    text: 'Visible on-device text for the focused window',
    privateView: false,
    allowed: true,
    throwRead: false,
    window: null as ForegroundInfo | null
  }
  let shots = 0
  let reads = 0
  const deps = {
    getScreenshot: async () => {
      shots += 1
      return {
        image: state.image,
        width: 800,
        height: 600,
        capturedAt: clock,
        dispId: 1,
        displayMismatch: false
      }
    },
    getSettings: () => ({
      backgroundScreenContext: true,
      localLlm: { enabled: false, modelId: 'qwen3.5-0.8b' }
    }),
    localReady: () => false,
    authorized: () => true,
    currentDisplayId: () => 1,
    privateViewOn: () => state.privateView,
    ensureLocalRuntimeStarted: async () => {},
    runtime: {
      baseURL: () => 'http://127.0.0.1:9/v1',
      sessionKey: () => 'sk-test',
      markActivity: () => {},
      beginStream: () => {},
      endStream: () => {},
      activeStreams: () => 0
    },
    startWatcher: () => ({ stop: () => {}, current: () => state.window, healthy: () => true }),
    extractScreenText: async () => {
      reads += 1
      if (state.throwRead) throw new Error('helper died')
      return state.text
    },
    screenCaptureGranted: () => state.allowed,
    fetchImpl: async () => {
      throw new Error('cloud vision must not be called')
    },
    now: () => clock,
    log: () => {},
    audit: () => {},
    platform: 'darwin'
  } as ScreenPreprocessDeps
  const sp = createScreenPreprocess(deps)
  const tick = (sp._test as { onRefreshTick: () => Promise<void> }).onRefreshTick
  return {
    sp,
    state,
    tick,
    advance: (ms: number) => {
      clock += ms
    },
    shots: () => shots,
    reads: () => reads
  }
}

describe('background reader uses the on-device OCR watch', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  function started(h: ReturnType<typeof harness>) {
    vi.useFakeTimers()
    h.sp.refresh()
    h.state.window = { windowId: 'w1', pid: 1, title: 't' }
    return h
  }

  it('samples on the short interval through the existing capture, and skips an unchanged frame', async () => {
    const h = started(harness())
    await h.tick()
    expect(h.shots()).toBe(1)
    expect(h.reads()).toBe(1)
    expect(h.sp.currentFreshContext()?.description).toBe(h.state.text)
    h.advance(OCR_WATCH_INTERVAL_MS)
    await h.tick()
    expect(h.shots()).toBe(2)
    expect(h.reads()).toBe(1)
    h.state.image = 'IMG_B'
    h.state.text = 'The calendar is open'
    h.advance(1)
    await h.tick()
    expect(h.reads()).toBe(2)
    expect(h.sp.currentFreshContext()?.description).toBe('The calendar is open')
    expect(frameDigest('IMG_A')).toBe(fnv1a('IMG_A'))
    h.sp.stop()
  })

  it('Private View and a closed screen gate do not capture', async () => {
    const blocked = started(harness())
    blocked.state.privateView = true
    await blocked.tick()
    expect(blocked.shots()).toBe(0)
    expect(blocked.reads()).toBe(0)
    expect(blocked.sp.currentFreshContext()).toBeNull()
    blocked.sp.stop()

    const denied = started(harness())
    denied.state.allowed = false
    await denied.tick()
    expect(denied.shots()).toBe(0)
    expect(denied.reads()).toBe(0)
    denied.sp.stop()
  })

  it('a thrown on-device read yields nothing and does not call out', async () => {
    const h = started(harness())
    h.state.throwRead = true
    await expect(h.tick()).resolves.toBeUndefined()
    expect(h.reads()).toBe(1)
    expect(h.sp.currentFreshContext()).toBeNull()
    h.sp.stop()
  })

  it('the armed reader ticks at the OCR interval, not the slow describe interval', async () => {
    const h = started(harness())
    await vi.advanceTimersByTimeAsync(OCR_WATCH_INTERVAL_MS)
    expect(h.shots()).toBe(1)
    await vi.advanceTimersByTimeAsync(OCR_WATCH_INTERVAL_MS)
    expect(h.shots()).toBe(2)
    h.sp.stop()
  })

  it('wires the watch to getScreenshot and does not open another capture stack', () => {
    const source = readFileSync(new URL('../../screen-preprocess.ts', import.meta.url), 'utf8')
    const watch = readFileSync(new URL('./ocr-watch.ts', import.meta.url), 'utf8')
    expect(source).toContain('OCR_WATCH_INTERVAL_MS')
    expect(source).toContain("capture: () => deps.getScreenshot('bg-screen')")
    expect(watch).not.toContain('desktopCapturer')
    expect(watch).not.toMatch(/\bfetch\b/)
  })
})
