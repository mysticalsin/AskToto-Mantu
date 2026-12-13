import { describe, expect, it } from 'vitest'
import { DEFAULT_MEETING_DETECTION_CONFIG } from '@shared/meeting-workflows'
import { createMeetingAutoStopEvaluator } from './meeting-auto-stop'

const CONFIG = {
  ...DEFAULT_MEETING_DETECTION_CONFIG,
  smartAutoStop: true,
  silenceStopMinutes: 15,
  rejoinGraceSeconds: 90
}

describe('meeting-auto-stop', () => {
  it('stops on call_window_closed after rejoin grace and cancels cleanly if user rejoins', () => {
    const evaluator = createMeetingAutoStopEvaluator()
    const t0 = 1_000_000

    // Window closes at t0: enters grace window (90s)
    const step1 = evaluator.step(
      {
        now: t0,
        hadCallWindow: true,
        callWindowOpen: false,
        hadTrackedAudio: true,
        trackedAudioActive: true,
        lastSpeechAt: t0
      },
      CONFIG
    )
    expect(step1.shouldStop).toBe(false)
    expect(step1.pendingReason).toBe('call_window_closed')
    expect(step1.graceRemainingSec).toBe(90)

    // Rejoins after 40s: cancels pending stop
    const step2 = evaluator.step(
      {
        now: t0 + 40_000,
        hadCallWindow: true,
        callWindowOpen: true,
        hadTrackedAudio: true,
        trackedAudioActive: true,
        lastSpeechAt: t0 + 40_000
      },
      CONFIG
    )
    expect(step2.shouldStop).toBe(false)
    expect(step2.pendingReason).toBeNull()

    // Closes again and stays closed >= 90s -> stops with call_window_closed
    evaluator.step(
      {
        now: t0 + 50_000,
        hadCallWindow: true,
        callWindowOpen: false,
        hadTrackedAudio: true,
        trackedAudioActive: true,
        lastSpeechAt: t0 + 50_000
      },
      CONFIG
    )
    const step4 = evaluator.step(
      {
        now: t0 + 140_000,
        hadCallWindow: true,
        callWindowOpen: false,
        hadTrackedAudio: true,
        trackedAudioActive: true,
        lastSpeechAt: t0 + 100_000
      },
      CONFIG
    )
    expect(step4.shouldStop).toBe(true)
    expect(step4.reason).toBe('call_window_closed')
  })

  it('stops on tracked_audio_ended after rejoin grace', () => {
    const evaluator = createMeetingAutoStopEvaluator()
    const t0 = 2_000_000
    evaluator.step(
      {
        now: t0,
        hadCallWindow: true,
        callWindowOpen: true,
        hadTrackedAudio: true,
        trackedAudioActive: false,
        lastSpeechAt: t0
      },
      CONFIG
    )
    const res = evaluator.step(
      {
        now: t0 + 91_000,
        hadCallWindow: true,
        callWindowOpen: true,
        hadTrackedAudio: true,
        trackedAudioActive: false,
        lastSpeechAt: t0
      },
      CONFIG
    )
    expect(res.shouldStop).toBe(true)
    expect(res.reason).toBe('tracked_audio_ended')
  })

  it('stops on calendar_ended_quiet after post-calendar quiet window', () => {
    const evaluator = createMeetingAutoStopEvaluator({ calendarQuietSeconds: 120 })
    const calEnd = 3_000_000
    const first = evaluator.step(
      {
        now: calEnd + 15_000,
        hadCallWindow: true,
        callWindowOpen: true,
        hadTrackedAudio: true,
        trackedAudioActive: true,
        lastSpeechAt: calEnd,
        calendarEndsAt: calEnd
      },
      CONFIG
    )
    expect(first.shouldStop).toBe(false)
    expect(first.pendingReason).toBe('calendar_ended_quiet')

    const second = evaluator.step(
      {
        now: calEnd + 135_000,
        hadCallWindow: true,
        callWindowOpen: true,
        hadTrackedAudio: true,
        trackedAudioActive: true,
        lastSpeechAt: calEnd,
        calendarEndsAt: calEnd
      },
      CONFIG
    )
    expect(second.shouldStop).toBe(true)
    expect(second.reason).toBe('calendar_ended_quiet')
  })

  it('stops on weak_inactivity when audio stays weak and window inactive', () => {
    const evaluator = createMeetingAutoStopEvaluator({ weakInactivitySeconds: 180 })
    const t0 = 4_000_000
    evaluator.step(
      {
        now: t0 + 5_000,
        hadCallWindow: true,
        callWindowOpen: true,
        hadTrackedAudio: true,
        trackedAudioActive: true,
        lastSpeechAt: t0,
        weakAudio: true,
        callWindowInactive: true
      },
      CONFIG
    )
    const res = evaluator.step(
      {
        now: t0 + 186_000,
        hadCallWindow: true,
        callWindowOpen: true,
        hadTrackedAudio: true,
        trackedAudioActive: true,
        lastSpeechAt: t0,
        weakAudio: true,
        callWindowInactive: true
      },
      CONFIG
    )
    expect(res.shouldStop).toBe(true)
    expect(res.reason).toBe('weak_inactivity')
  })

  it('triggers continuous_silence_failsafe at configured silenceStopMinutes (default 15 min)', () => {
    const evaluator = createMeetingAutoStopEvaluator()
    const t0 = 5_000_000
    const res = evaluator.step(
      {
        now: t0 + 15 * 60_000,
        hadCallWindow: false,
        callWindowOpen: false,
        hadTrackedAudio: false,
        trackedAudioActive: false,
        lastSpeechAt: t0
      },
      CONFIG
    )
    expect(res.shouldStop).toBe(true)
    expect(res.reason).toBe('continuous_silence_failsafe')
  })

  it('does not stop when smartAutoStop is disabled', () => {
    const evaluator = createMeetingAutoStopEvaluator()
    const t0 = 6_000_000
    const res = evaluator.step(
      {
        now: t0 + 60 * 60_000,
        hadCallWindow: true,
        callWindowOpen: false,
        hadTrackedAudio: true,
        trackedAudioActive: false,
        lastSpeechAt: t0
      },
      { ...CONFIG, smartAutoStop: false }
    )
    expect(res.shouldStop).toBe(false)
    expect(res.reason).toBeNull()
  })
})
