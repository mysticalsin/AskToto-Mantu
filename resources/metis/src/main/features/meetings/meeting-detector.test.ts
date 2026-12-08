import { describe, expect, it } from 'vitest'
import { DEFAULT_MEETING_DETECTION_CONFIG } from '@shared/meeting-workflows'
import {
  CALL_DETECTED_PROMPT_TEXT,
  createMeetingDetector,
  evaluateMeetingSignals
} from './meeting-detector'

const ENABLED_CONFIG = { ...DEFAULT_MEETING_DETECTION_CONFIG, autoDetectCalls: true }

describe('meeting-detector', () => {
  it('detects Teams, Zoom, Google Meet, Webex, and Slack Huddle signals', () => {
    expect(
      evaluateMeetingSignals({
        appName: 'Microsoft Teams',
        windowTitle: 'Q3 SteerCo | Meeting',
        micActive: true,
        alreadyListening: false
      })
    ).toMatchObject({ platform: 'teams', strongCallIndicator: true })

    expect(
      evaluateMeetingSignals({
        appName: 'zoom.us',
        windowTitle: 'Zoom Meeting',
        micActive: true,
        alreadyListening: false
      })
    ).toMatchObject({ platform: 'zoom', strongCallIndicator: true })

    expect(
      evaluateMeetingSignals({
        appName: 'Google Chrome',
        browserUrl: 'https://meet.google.com/abc-defg-hij',
        micActive: true,
        alreadyListening: false
      })
    ).toMatchObject({ platform: 'google-meet', callKey: 'google-meet:abc-defg-hij' })

    expect(
      evaluateMeetingSignals({
        appName: 'Webex',
        windowTitle: 'Client Architecture Meeting',
        cameraActive: true,
        micActive: false,
        alreadyListening: false
      })
    ).toMatchObject({ platform: 'webex', strongCallIndicator: true })

    expect(
      evaluateMeetingSignals({
        appName: 'Slack',
        windowTitle: 'Huddle - #eng-platform',
        micActive: true,
        alreadyListening: false
      })
    ).toMatchObject({ platform: 'slack-huddle', strongCallIndicator: true })
  })

  it('ignores idle app windows without active call or media signals', () => {
    expect(
      evaluateMeetingSignals({
        appName: 'Microsoft Teams',
        windowTitle: 'Chat | Tony',
        micActive: false,
        cameraActive: false,
        alreadyListening: false
      })
    ).toBeNull()

    expect(
      evaluateMeetingSignals({
        appName: 'Google Chrome',
        browserUrl: 'https://meet.google.com/',
        micActive: false,
        alreadyListening: false
      })
    ).toBeNull()
  })

  it('never prompts when autoDetectCalls is disabled or already listening', () => {
    const detector = createMeetingDetector()
    const base = {
      appName: 'zoom.us',
      windowTitle: 'Zoom Meeting',
      micActive: true,
      now: 100_000
    }

    expect(
      detector.evaluate(
        { ...base, alreadyListening: false },
        { ...DEFAULT_MEETING_DETECTION_CONFIG, autoDetectCalls: false }
      )
    ).toBeNull()

    expect(detector.evaluate({ ...base, alreadyListening: true }, ENABLED_CONFIG)).toBeNull()
  })

  it('emits consent prompt once per call and suppresses repeats via cooldown and dismissal', () => {
    const detector = createMeetingDetector({
      promptCooldownMs: 10 * 60_000,
      globalCooldownMs: 60_000
    })

    const snap = {
      appName: 'Google Chrome',
      browserUrl: 'https://meet.google.com/xyz-abcd-efg',
      micActive: true,
      alreadyListening: false,
      calendarHint: { id: 'evt-42', title: 'Client Discovery Call' },
      now: 1_000_000
    }

    const first = detector.evaluate(snap, ENABLED_CONFIG)
    expect(first).not.toBeNull()
    expect(first?.message).toBe(CALL_DETECTED_PROMPT_TEXT)
    expect(first?.confidence).toBe('high')
    expect(first?.title).toBe('Client Discovery Call')
    expect(first?.calendarEventId).toBe('evt-42')

    // Same call does not nag on subsequent polls, and is not falsely marked dismissed
    expect(detector.evaluate({ ...snap, now: 1_030_000 }, ENABLED_CONFIG)).toBeNull()
    expect(detector.isDismissed(first!.callKey, 1_030_000)).toBe(false)

    // Accepted calls stay suppressed past promptCooldownMs and are not reported as dismissed
    detector.markAccepted(first!.callKey, 1_030_000)
    expect(detector.isDismissed(first!.callKey, 1_030_000)).toBe(false)
    expect(detector.evaluate({ ...snap, now: 3_000_000 }, ENABLED_CONFIG)).toBeNull()

    // Explicit dismiss extends suppression and marks the call dismissed
    detector.dismiss('zoom:meeting-2', 1_030_000)
    expect(detector.isDismissed('zoom:meeting-2', 1_200_000)).toBe(true)
    expect(
      detector.evaluate(
        {
          appName: 'zoom.us',
          windowTitle: 'Zoom Meeting',
          browserUrl: 'https://zoom.us/j/meeting-2',
          micActive: true,
          alreadyListening: false,
          now: 1_200_000
        },
        ENABLED_CONFIG
      )
    ).toBeNull()

    // Different call after global cooldown triggers cleanly
    const second = detector.evaluate(
      {
        appName: 'zoom.us',
        windowTitle: 'Zoom Meeting',
        browserUrl: 'https://zoom.us/j/meeting-3',
        micActive: true,
        alreadyListening: false,
        now: 1_200_000
      },
      ENABLED_CONFIG
    )
    expect(second?.platform).toBe('zoom')
    expect(second?.callKey).toBe('zoom:meeting-3')
  })
})
