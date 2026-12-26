import { describe, expect, it, vi } from 'vitest'
import type { ForegroundInfo, ForegroundWatcher } from './foreground-watcher'
import { CURSOR_WATCH_FULL_TICK_MS } from './island/cursor-watch'
import { createScreenPreprocess, type ScreenPreprocessDeps, type ScreenShot } from './screen-preprocess'

describe('hidden idle rest', () => {
  it('calls onPausedHidden to release the OCR utility process when appHidden is true', async () => {
    const onPausedHidden = vi.fn()
    const getScreenshot = vi.fn(
      async (): Promise<ScreenShot> => ({
        image: 'IMG',
        width: 320,
        height: 180,
        capturedAt: 1_000,
        dispId: 1,
        displayMismatch: false
      })
    )
    const current: ForegroundInfo = { windowId: 'com.apple.TextEdit', pid: 42, title: 'Notes' }
    const watcher: ForegroundWatcher = {
      stop: () => undefined,
      current: () => current,
      healthy: () => true
    }
    const deps = {
      getScreenshot,
      getSettings: () => ({ backgroundScreenContext: true, localLlm: { enabled: false, modelId: '' } }),
      localReady: () => false,
      authorized: () => true,
      currentDisplayId: () => 1,
      privateViewOn: () => false,
      ensureLocalRuntimeStarted: async () => undefined,
      runtime: {
        baseURL: () => '',
        sessionKey: () => '',
        markActivity: () => undefined,
        beginStream: () => undefined,
        endStream: () => undefined,
        activeStreams: () => 0
      },
      startWatcher: () => watcher,
      extractScreenText: async () => 'hello',
      appHidden: () => true,
      onPausedHidden,
      now: () => 1_000
    } as ScreenPreprocessDeps

    const sp = createScreenPreprocess(deps)
    sp.refresh()
    await sp._test.describeForWindow(current.windowId)
    sp.stop()

    expect(getScreenshot).not.toHaveBeenCalled()
    expect(onPausedHidden).toHaveBeenCalledTimes(1)
  })

  it('uses a 1s full-tick budget when the pointer is stationary in hide layout', () => {
    expect(CURSOR_WATCH_FULL_TICK_MS).toBeGreaterThanOrEqual(1_000)
  })
})
