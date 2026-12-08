import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { DEFAULT_MEETING_DETECTION_CONFIG, type MeetingDetectionConfig } from '@shared/meeting-workflows'
import {
  createInitialAutoStopState,
  createMeetingAutoStopEvaluator,
  evaluateMeetingAutoStopStep,
  type AutoStopSnapshot
} from './meeting-auto-stop'

const BASE_CONFIG: MeetingDetectionConfig = {
  ...DEFAULT_MEETING_DETECTION_CONFIG,
  smartAutoStop: true,
  silenceStopMinutes: 15,
  rejoinGraceSeconds: 90
}

describe('meeting-auto-stop invariants (fast-check)', () => {
  it('latches stopped state permanently with the original reason until explicit reset()', () => {
    const snapArb: fc.Arbitrary<AutoStopSnapshot> = fc.record({
      now: fc.integer({ min: 0, max: 10_000_000 }),
      hadCallWindow: fc.boolean(),
      callWindowOpen: fc.boolean(),
      hadTrackedAudio: fc.boolean(),
      trackedAudioActive: fc.boolean(),
      lastSpeechAt: fc.integer({ min: 0, max: 10_000_000 }),
      weakAudio: fc.boolean(),
      callWindowInactive: fc.boolean(),
      calendarEndsAt: fc.option(fc.integer({ min: 0, max: 10_000_000 }), { nil: null })
    })
    const seqArb = fc.array(fc.tuple(snapArb, fc.boolean()), { minLength: 1, maxLength: 12 })

    fc.assert(
      fc.property(seqArb, (steps) => {
        const evaluator = createMeetingAutoStopEvaluator()
        let latchedReason: string | null = null

        for (const [snap, smartAutoStop] of steps) {
          const ev = evaluator.step(snap, { ...BASE_CONFIG, smartAutoStop })
          if (latchedReason !== null) {
            expect(ev.shouldStop).toBe(true)
            expect(ev.reason).toBe(latchedReason)
            expect(evaluator.getState().kind).toBe('stopped')
          } else if (ev.shouldStop) {
            expect(ev.reason).not.toBeNull()
            latchedReason = ev.reason
            expect(evaluator.getState().kind).toBe('stopped')
          }
        }

        // After reset, evaluator returns to monitoring cleanly
        evaluator.reset()
        expect(evaluator.getState().kind).toBe('monitoring')
      }),
      { seed: 20261227, numRuns: 200 }
    )
  })

  it('never rewinds effective time or extends graceRemainingSec on backward clock jumps', () => {
    const jumpArb = fc.array(fc.integer({ min: -500_000, max: 30_000 }), { minLength: 2, maxLength: 15 })

    fc.assert(
      fc.property(jumpArb, (deltas) => {
        let state = createInitialAutoStopState()
        const t0 = 5_000_000
        let wallNow = t0
        let prevEffNow = -Infinity
        let prevGrace: number | null = null

        for (const d of deltas) {
          wallNow += d
          const res = evaluateMeetingAutoStopStep(
            state,
            {
              now: wallNow,
              hadCallWindow: true,
              callWindowOpen: false,
              hadTrackedAudio: true,
              trackedAudioActive: true,
              lastSpeechAt: t0
            },
            BASE_CONFIG
          )
          state = res.state
          if (state.lastNow !== null) {
            expect(state.lastNow).toBeGreaterThanOrEqual(prevEffNow)
            prevEffNow = state.lastNow
          }
          if (res.evaluation.graceRemainingSec !== null) {
            expect(res.evaluation.graceRemainingSec).toBeLessThanOrEqual(BASE_CONFIG.rejoinGraceSeconds)
            if (prevGrace !== null) {
              expect(res.evaluation.graceRemainingSec).toBeLessThanOrEqual(prevGrace)
            }
            prevGrace = res.evaluation.graceRemainingSec
          }
        }
      }),
      { seed: 20261228, numRuns: 150 }
    )
  })

  it('tracks continuous_silence_failsafe remaining time monotonically and stops at threshold', () => {
    const silenceMinArb = fc.integer({ min: 1, max: 30 })
    const fractionArb = fc.double({ min: 0.01, max: 0.99, noNaN: true })

    fc.assert(
      fc.property(silenceMinArb, fractionArb, (silenceStopMinutes, frac) => {
        const cfg: MeetingDetectionConfig = { ...BASE_CONFIG, silenceStopMinutes }
        const failsafeMs = silenceStopMinutes * 60_000
        const t0 = 10_000_000
        const elapsed = Math.max(1, Math.floor(failsafeMs * frac))

        const mid = evaluateMeetingAutoStopStep(
          createInitialAutoStopState(),
          {
            now: t0 + elapsed,
            hadCallWindow: false,
            callWindowOpen: false,
            hadTrackedAudio: false,
            trackedAudioActive: false,
            lastSpeechAt: t0
          },
          cfg
        )
        expect(mid.evaluation.shouldStop).toBe(false)
        expect(mid.evaluation.pendingReason).toBe('continuous_silence_failsafe')
        expect(mid.evaluation.graceRemainingSec).toBe(Math.ceil((failsafeMs - elapsed) / 1000))

        const end = evaluateMeetingAutoStopStep(
          mid.state,
          {
            now: t0 + failsafeMs,
            hadCallWindow: false,
            callWindowOpen: false,
            hadTrackedAudio: false,
            trackedAudioActive: false,
            lastSpeechAt: t0
          },
          cfg
        )
        expect(end.evaluation.shouldStop).toBe(true)
        expect(end.evaluation.reason).toBe('continuous_silence_failsafe')
        expect(end.state.kind).toBe('stopped')
      }),
      { seed: 20261229, numRuns: 150 }
    )
  })
})
