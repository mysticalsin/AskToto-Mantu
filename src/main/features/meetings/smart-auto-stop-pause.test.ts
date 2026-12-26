import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_MEETING_DETECTION_CONFIG } from '@shared/meeting-workflows'
import { createSmartAutoStopController } from './smart-auto-stop-controller'

const MINUTE = 60_000

describe('smart auto-stop and a paused meeting', () => {
  it('does not count paused time as silence, and counts it again after resume', async () => {
    let now = 1_000_000
    let paused = true
    const stopListening = vi.fn()
    const controller = createSmartAutoStopController({
      getConfig: () => ({ ...DEFAULT_MEETING_DETECTION_CONFIG, smartAutoStop: true }),
      isListening: () => true,
      isPaused: () => paused,
      probeOpenWindowTitles: () => null,
      stopListening,
      now: () => now
    })
    for (let i = 0; i < 40; i++) {
      now += MINUTE
      await controller.poll()
    }
    expect(stopListening).not.toHaveBeenCalled()
    paused = false
    for (let i = 0; i < 40; i++) {
      now += MINUTE
      await controller.poll()
    }
    expect(stopListening).toHaveBeenCalledTimes(1)
  })
})
