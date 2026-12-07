import { afterEach, describe, expect, it, vi } from 'vitest'

// Pin a standard workstation budget so adaptiveDeviceBudget() uses the default 6s idle cadence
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
import { noteLiveCluster, resetScreenSpeakers, screenSpeakerName } from './features/speaker-from-screen'
import { createScreenPreprocess, type ScreenPreprocess, type ScreenPreprocessDeps } from './screen-preprocess'

/**
 * A held Teams ring does not change the screenshot hash. Each reader tick must still
 * feed the last score. Reading the same frame again is the wrong fix.
 */
function heldHarness(platform: 'darwin' | 'win32', nowFn?: () => number) {
  let clock = 1_000_000
  let reads = 0
  let shots = 0
  let current: ForegroundInfo | null = null
  const now = nowFn ?? (() => clock)
  const deps = {
    getScreenshot: async () => {
      shots += 1
      return {
        image: 'TEAMS_FRAME',
        width: 320,
        height: 180,
        capturedAt: now(),
        dispId: 1,
        displayMismatch: false
      }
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
      reads += 1
      return {
        text: {
          width: 320,
          height: 180,
          lines: [{ text: 'Quarterly review notes stay on this device only.', x: 8, y: 8, w: 200, h: 16 }]
        },
        pictures: [],
        speakers: [{ name: 'Nia Quill', score: 0.92 }]
      }
    },
    appHidden: () => false,
    privateWindow: () => false,
    screenCaptureGranted: () => true,
    now,
    log: () => undefined,
    audit: () => undefined,
    platform
  } as ScreenPreprocessDeps
  const sp = createScreenPreprocess(deps)
  sp.refresh()
  return {
    sp,
    setWindow: (windowId: string, title: string) => {
      current = { windowId, pid: 1, title }
    },
    advance: (ms: number) => {
      clock += ms
    },
    now,
    reads: () => reads,
    shots: () => shots
  }
}

async function sixHeldTicks(
  sp: ScreenPreprocess,
  advance: (ms: number) => void,
  now: () => number,
  windowId: string
): Promise<void> {
  for (let tick = 1; tick <= 6; tick += 1) {
    await sp._test.describeForWindow(windowId)
    advance(1_000)
    if (tick === 4 || tick === 6) noteLiveCluster('Speaker 1', now())
  }
}

describe('held Teams speaking indicator', () => {
  let stop: (() => void) | null = null

  afterEach(() => {
    stop?.()
    stop = null
    resetScreenSpeakers()
    vi.useRealTimers()
  })

  it('names the voice from six unchanged Teams frames one second apart', async () => {
    resetScreenSpeakers()
    const h = heldHarness('darwin')
    stop = () => h.sp.stop()
    h.setWindow('com.microsoft.teams2', 'Microsoft Teams')
    await sixHeldTicks(h.sp, h.advance, h.now, 'com.microsoft.teams2')
    expect(h.reads()).toBe(1)
    expect(screenSpeakerName('Speaker 1')).toBe('Nia Quill')
  })

  it('names the voice from a Windows Teams title when the frame hash does not change', async () => {
    resetScreenSpeakers()
    const h = heldHarness('win32')
    stop = () => h.sp.stop()
    h.setWindow('teams-window', 'Microsoft Teams')
    await sixHeldTicks(h.sp, h.advance, h.now, 'teams-window')
    expect(h.reads()).toBe(1)
    expect(screenSpeakerName('Speaker 1')).toBe('Nia Quill')
  })

  it('keeps feeding the held score once a second after the screen goes idle', async () => {
    vi.useFakeTimers({ now: 1_000_000 })
    resetScreenSpeakers()
    const h = heldHarness('darwin', () => Date.now())
    stop = () => h.sp.stop()
    h.setWindow('com.microsoft.teams2', 'Microsoft Teams')
    await h.sp._test.describeForWindow('com.microsoft.teams2')
    await vi.advanceTimersByTimeAsync(6_000)
    for (let step = 0; step < 7; step += 1) {
      await vi.advanceTimersByTimeAsync(1_000)
      const t = Date.now()
      if (t === 1_010_000 || t === 1_013_000) noteLiveCluster('Speaker 1', t)
    }
    expect(h.reads()).toBe(1)
    expect(h.shots()).toBe(3)
    expect(screenSpeakerName('Speaker 1')).toBe('Nia Quill')
  })
})
