import { describe, expect, it, vi } from 'vitest'

// Pin a standard workstation budget so adaptiveDeviceBudget() stays on the default IDLE_INTERVAL_MS
// even on 2-core / 4-core CI runners (ubuntu-latest / windows-latest).
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return {
    ...actual,
    cpus: () => Array.from({ length: 10 }, () => ({ model: 'test-cpu', speed: 2400, times: { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 } })),
    totalmem: () => 32 * 1024 ** 3
  }
})

import type { ForegroundInfo, ForegroundWatcher } from './foreground-watcher'
import {
  createScreenPreprocess,
  installWindowListForTest,
  windowsAllHidden,
  type ScreenPreprocessDeps,
  type ScreenShot
} from './screen-preprocess'
import { IDLE_INTERVAL_MS } from './features/screen-ocr/read-cadence'

/**
 * The constant reader keeps the last good text, skips excluded and hidden screens, and stops when
 * screen permission is gone. These cases fail when the loop still re-reads or drops the cache.
 */
function harness(init?: { granted?: boolean; locked?: boolean; omitAppHidden?: boolean }) {
  let clock = 1_000_000
  let shots = 0
  let ocrCalls = 0
  let hidden = false
  let privateWindow = false
  let granted = init?.granted ?? true
  let image = 'IMG_A'
  let throwRead = false
  let blankRead = false
  let dirty: ScreenShot['dirtyRects']
  let current: ForegroundInfo | null = null
  const deps = {
    getScreenshot: async () => {
      shots += 1
      const shot: ScreenShot = {
        image,
        width: 320,
        height: 180,
        capturedAt: clock,
        dispId: 1,
        displayMismatch: false,
        ...(dirty ? { dirtyRects: dirty } : {})
      }
      return shot
    },
    getSettings: () => ({ backgroundScreenContext: true, localLlm: { enabled: false, modelId: '' } }),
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
    readScreen: async () => {
      ocrCalls += 1
      if (throwRead) throw new Error('helper died')
      if (blankRead) return null
      return {
        text: {
          width: 320,
          height: 180,
          lines: [{ text: 'Quarterly review notes stay on this device only.', x: 8, y: 8, w: 200, h: 16 }]
        },
        pictures: []
      }
    },
    ...(init?.omitAppHidden ? {} : { appHidden: () => hidden }),
    privateWindow: () => privateWindow,
    readerGates: () => ({
      batterySaver: false,
      listenHeadroomLow: false,
      locked: init?.locked === true,
      displayAsleep: false
    }),
    screenCaptureGranted: () => granted,
    now: () => clock,
    log: () => undefined,
    audit: () => undefined,
    platform: 'darwin'
  } as ScreenPreprocessDeps
  const sp = createScreenPreprocess(deps)
  sp.refresh()
  return {
    sp,
    setWindow: (windowId: string) => {
      current = { windowId, pid: 1, title: 't' }
    },
    hide: (on: boolean) => {
      hidden = on
    },
    setPrivate: (on: boolean) => {
      privateWindow = on
    },
    revoke: () => {
      granted = false
    },
    setImage: (next: string) => {
      image = next
    },
    setDirty: (rects: ScreenShot['dirtyRects']) => {
      dirty = rects
    },
    failRead: (on: boolean) => {
      throwRead = on
    },
    blankRead: (on: boolean) => {
      blankRead = on
    },
    advance: (ms: number) => {
      clock += ms
    },
    shots: () => shots,
    ocrCalls: () => ocrCalls
  }
}

describe('constant screen reader', () => {
  it('does not capture while the app is hidden', async () => {
    const h = harness()
    h.setWindow('com.example.notes')
    h.hide(true)
    await h.sp._test.describeForWindow('com.example.notes')
    expect(h.shots()).toBe(0)
    expect(h.ocrCalls()).toBe(0)
    h.sp.stop()
  })

  it('does not read an excluded app, preserves cache on self-Metis focus, and drops cache on sensitive excluded apps', async () => {
    const h = harness()
    h.setWindow('com.example.notes')
    await h.sp._test.describeForWindow('com.example.notes')
    expect(h.sp._test.peekCache()?.description).toContain('Quarterly review')
    // Focusing Metis itself does not run OCR on Metis AND keeps the underlying window cache warm for 0ms clicks:
    h.setWindow('com.mantu.asktoto')
    h.advance(8_000)
    h.setImage('IMG_B')
    await h.sp._test.describeForWindow('com.mantu.asktoto')
    expect(h.sp._test.peekCache()?.description).toContain('Quarterly review')
    expect(h.ocrCalls()).toBe(1)
    // Switching to an excluded sensitive app (e.g. password manager) immediately wipes cached text and never reads:
    h.setWindow('com.1password.1password')
    h.advance(8_000)
    await h.sp._test.describeForWindow('com.1password.1password')
    expect(h.sp._test.peekCache()).toBeNull()
    expect(h.ocrCalls()).toBe(1)
    h.sp.stop()
  })

  it('keeps the last good text when the helper throws, and waits before trying again', async () => {
    const h = harness()
    h.setWindow('com.example.notes')
    await h.sp._test.describeForWindow('com.example.notes')
    const first = h.sp._test.peekCache()
    expect(first?.description).toContain('Quarterly review')
    h.failRead(true)
    h.setImage('IMG_B')
    h.advance(1_500)
    await h.sp._test.describeForWindow('com.example.notes')
    expect(h.sp._test.peekCache()).toBeNull()
    expect(h.sp.recent()).toEqual([])
    expect(h.sp.currentFreshContext()).toEqual({
      description: first?.description,
      capturedAt: first?.capturedAt
    })
    const calls = h.ocrCalls()
    await h.sp._test.describeForWindow('com.example.notes')
    expect(h.ocrCalls()).toBe(calls)
    h.sp.stop()
  })

  it('stops the loop when screen permission is revoked', async () => {
    const h = harness()
    h.setWindow('com.example.notes')
    expect(h.sp.isActive()).toBe(true)
    h.revoke()
    await h.sp._test.onRefreshTick()
    expect(h.sp.isActive()).toBe(false)
    expect(h.sp._test.readerStatus()).toBe('permission-revoked')
    h.sp.stop()
  })

  it('does not re-read when the capture reports no dirty rectangles', async () => {
    const h = harness()
    h.setWindow('com.example.notes')
    await h.sp._test.describeForWindow('com.example.notes')
    h.setDirty([])
    h.setImage('IMG_B')
    h.advance(8_000)
    await h.sp._test.describeForWindow('com.example.notes')
    expect(h.ocrCalls()).toBe(1)
    expect(h.sp._test.peekCache()?.description).toContain('Quarterly review')
    h.sp.stop()
  })

  it('drops cached text and does not read a private window', async () => {
    const h = harness()
    h.setWindow('com.example.notes')
    await h.sp._test.describeForWindow('com.example.notes')
    expect(h.ocrCalls()).toBe(1)
    h.setPrivate(true)
    h.advance(8_000)
    h.setImage('IMG_B')
    await h.sp._test.describeForWindow('com.example.notes')
    expect(h.ocrCalls()).toBe(1)
    expect(h.sp._test.peekCache()).toBeNull()
    expect(h.sp.currentFreshContext()).toBeNull()
    h.sp.stop()
  })

  it('treats an empty window list as visible and a fully hidden list as hidden', () => {
    expect(windowsAllHidden([])).toBe(false)
    expect(windowsAllHidden([{ isVisible: () => true }, { isVisible: () => false }])).toBe(false)
    expect(windowsAllHidden([{ isVisible: () => false }])).toBe(true)
  })

  it('still reads when the window list is empty and the caller did not pass appHidden', async () => {
    installWindowListForTest(() => [])
    try {
      const h = harness({ omitAppHidden: true })
      h.setWindow('com.example.notes')
      await h.sp._test.describeForWindow('com.example.notes')
      expect(h.ocrCalls()).toBe(1)
      h.sp.stop()
    } finally {
      installWindowListForTest(null)
    }
  })

  it('pauses when every window is hidden and the caller did not pass appHidden', async () => {
    installWindowListForTest(() => [{ isVisible: () => false }])
    try {
      const h = harness({ omitAppHidden: true })
      h.setWindow('com.example.notes')
      await h.sp._test.describeForWindow('com.example.notes')
      expect(h.shots()).toBe(0)
      expect(h.ocrCalls()).toBe(0)
      h.sp.stop()
    } finally {
      installWindowListForTest(null)
    }
  })

  it('arms the next look on the idle wait while the screen is locked', () => {
    const delays: number[] = []
    const real = globalThis.setTimeout
    const spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation((fn, ms) => {
      if (typeof ms === 'number') delays.push(ms)
      return real(fn, ms)
    })
    try {
      const h = harness({ locked: true })
      expect(delays).toContain(IDLE_INTERVAL_MS)
      h.sp.stop()
    } finally {
      spy.mockRestore()
    }
  })

  it('resumes a read after the hide ends', async () => {
    const h = harness()
    h.setWindow('com.example.notes')
    h.hide(true)
    await h.sp._test.describeForWindow('com.example.notes')
    expect(h.ocrCalls()).toBe(0)
    h.hide(false)
    await h.sp._test.describeForWindow('com.example.notes')
    expect(h.ocrCalls()).toBe(1)
    expect(h.sp.currentFreshContext()?.description).toContain('Quarterly review')
    h.sp.stop()
  })

  it('treats a null reading as an empty screen and drops the previous text', async () => {
    const h = harness()
    h.setWindow('com.example.notes')
    await h.sp._test.describeForWindow('com.example.notes')
    expect(h.sp.currentFreshContext()?.description).toContain('Quarterly review')
    h.blankRead(true)
    h.setImage('IMG_B')
    h.advance(1_500)
    await h.sp._test.describeForWindow('com.example.notes')
    expect(h.sp.currentFreshContext()).toBeNull()
    h.sp.stop()
  })

  it('keeps the last good text when the helper rejects, then drops it on a window change', async () => {
    const h = harness()
    h.setWindow('com.example.notes')
    await h.sp._test.describeForWindow('com.example.notes')
    const first = h.sp.currentFreshContext()
    expect(first?.description).toContain('Quarterly review')
    h.failRead(true)
    h.setImage('IMG_B')
    h.advance(1_500)
    await h.sp._test.describeForWindow('com.example.notes')
    expect(h.sp.currentFreshContext()).toEqual({
      description: first?.description,
      capturedAt: first?.capturedAt
    })
    const shots = h.shots()
    await h.sp._test.describeForWindow('com.example.notes')
    expect(h.shots()).toBe(shots)
    h.sp._test.handleWindowChange({ windowId: 'com.example.other', pid: 2, title: 'other' })
    expect(h.sp.currentFreshContext()).toBeNull()
    h.sp.stop()
  })

  it('does not serve the empty-screen line after a blank read and a later rejection', async () => {
    const h = harness()
    h.setWindow('com.example.notes')
    await h.sp._test.describeForWindow('com.example.notes')
    expect(h.sp.currentFreshContext()?.description).toContain('Quarterly review')
    h.blankRead(true)
    h.setImage('IMG_B')
    h.advance(1_500)
    await h.sp._test.describeForWindow('com.example.notes')
    expect(h.sp.currentFreshContext()).toBeNull()
    h.blankRead(false)
    h.failRead(true)
    h.setImage('IMG_C')
    h.advance(1_500)
    const beforeReject = h.shots()
    await h.sp._test.describeForWindow('com.example.notes')
    expect(h.shots()).toBe(beforeReject + 1)
    expect(h.sp.currentFreshContext()).toBeNull()
    const shots = h.shots()
    await h.sp._test.describeForWindow('com.example.notes')
    expect(h.shots()).toBe(shots)
    h.advance(250)
    const afterBackoff = h.shots()
    await h.sp._test.describeForWindow('com.example.notes')
    expect(h.shots()).toBe(afterBackoff + 1)
    expect(h.sp.currentFreshContext()).toBeNull()
    h.sp.stop()
  })
})
