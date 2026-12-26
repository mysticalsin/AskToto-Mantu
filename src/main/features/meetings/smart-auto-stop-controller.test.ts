import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_MEETING_DETECTION_CONFIG, type MeetingDetectionConfig } from '@shared/meeting-workflows'
import {
  createSmartAutoStopController,
  formatAutoStopNotification,
  hasActiveCallWindow,
  resolveLinkedCalendarWindow
} from './smart-auto-stop-controller'

const CONFIG: MeetingDetectionConfig = {
  ...DEFAULT_MEETING_DETECTION_CONFIG,
  autoDetectCalls: false,
  smartAutoStop: true,
  silenceStopMinutes: 5,
  rejoinGraceSeconds: 90
}

describe('hasActiveCallWindow', () => {
  it('detects active Zoom, Google Meet, Webex, Slack Huddle, and Teams call windows', () => {
    expect(hasActiveCallWindow(['Zoom Meeting'])).toBe(true)
    expect(hasActiveCallWindow(['Zoom Webinar'])).toBe(true)
    expect(hasActiveCallWindow(['Meet - abc-defg-hij - Google Chrome'])).toBe(true)
    expect(hasActiveCallWindow(['Webex Meeting'])).toBe(true)
    expect(hasActiveCallWindow(['Slack | Huddle with Design'])).toBe(true)
    expect(hasActiveCallWindow(['Call with Alice | Microsoft Teams'])).toBe(true)
    expect(hasActiveCallWindow(['Meeting compact view | Microsoft Teams'])).toBe(true)
    // New Teams opens a dedicated meeting window alongside the main app window (EN & FR)
    expect(hasActiveCallWindow(['Chat | Microsoft Teams', 'Q3 Architecture Sync | Microsoft Teams'])).toBe(true)
    expect(hasActiveCallWindow(['Conversation | Microsoft Teams', 'Point Hebdo | Microsoft Teams'])).toBe(true)
    // Linked calendar subject match even if only the meeting window is open
    expect(hasActiveCallWindow(['Client Steering | Microsoft Teams'], 'Client Steering')).toBe(true)
  })

  it('ignores idle Teams/Zoom tabs and unrelated app windows', () => {
    expect(hasActiveCallWindow(['Chat | Microsoft Teams'])).toBe(false)
    expect(hasActiveCallWindow(['Calendar | Microsoft Teams', 'Activity | Microsoft Teams'])).toBe(false)
    expect(hasActiveCallWindow(['Conversation | Microsoft Teams', 'Calendrier | Microsoft Teams'])).toBe(false)
    expect(hasActiveCallWindow(['Zoom Workplace'])).toBe(false)
    expect(hasActiveCallWindow(['Visual Studio Code', 'Google Chrome'])).toBe(false)
  })
})

describe('resolveLinkedCalendarWindow', () => {
  it('links the closest overlapping non-all-day calendar event', () => {
    const start = Date.parse('2026-12-16T14:00:00Z')
    const end = Date.parse('2026-12-16T14:30:00Z')
    const matched = resolveLinkedCalendarWindow(
      [
        {
          subject: 'Company Holiday',
          start: '2026-12-16T00:00:00Z',
          end: '2026-12-17T00:00:00Z',
          allDay: true,
          online: false,
          attendees: 0
        },
        {
          subject: 'Weekly Sync',
          start: '2026-12-16T14:00:00Z',
          end: '2026-12-16T14:30:00Z',
          allDay: false,
          online: true,
          attendees: 2
        }
      ],
      start + 60_000,
      (raw) => Date.parse(raw)
    )
    expect(matched).toEqual({ title: 'Weekly Sync', endsAt: end })
  })
})

describe('a recording with no invite of its own', () => {
  const at = (iso: string): number => Date.parse(iso)
  const block = (attendees: number, online: boolean) => ({
    subject: 'Block',
    start: '2026-12-16T14:00:00Z',
    end: '2026-12-16T14:30:00Z',
    allDay: false,
    online,
    attendees
  })

  it('is not tied to a meeting that had already ended when it started', () => {
    expect(resolveLinkedCalendarWindow([block(2, true)], at('2026-12-16T14:33:00Z'), at)).toBeNull()
  })

  it('is not tied to a block with nobody else and no call link', () => {
    expect(resolveLinkedCalendarWindow([block(0, false)], at('2026-12-16T14:05:00Z'), at)).toBeNull()
  })
})

describe('createSmartAutoStopController', () => {
  it('triggers continuous_silence_failsafe after silenceStopMinutes even when autoDetectCalls is false and window probe is null', async () => {
    let now = 1_000_000
    let listening = true
    const stopListening = vi.fn(() => {
      listening = false
    })
    const notify = vi.fn()

    const ctrl = createSmartAutoStopController({
      getConfig: () => CONFIG,
      isListening: () => listening,
      probeOpenWindowTitles: () => null,
      stopListening,
      notify,
      now: () => now
    })

    ctrl.noteListeningChange(true, now)

    // 4 min of silence: still listening
    now += 4 * 60_000
    await ctrl.poll()
    expect(stopListening).not.toHaveBeenCalled()

    // Speech resets silence clock
    ctrl.noteSpeechActivity(now)
    now += 4 * 60_000
    await ctrl.poll()
    expect(stopListening).not.toHaveBeenCalled()

    // 5 full minutes after last speech: stops cleanly once + notifies
    now += 60_000
    await ctrl.poll()
    expect(stopListening).toHaveBeenCalledTimes(1)
    expect(stopListening).toHaveBeenCalledWith('continuous_silence_failsafe')
    expect(notify).toHaveBeenCalledWith('Métis stopped recording', 'No speech detected for 5 min.')
  })

  it('triggers call_window_closed after rejoinGraceSeconds and cancels if user rejoins within grace', async () => {
    let now = 2_000_000
    let listening = true
    let openWindows: readonly string[] | null = ['Chat | Microsoft Teams', 'Product Review | Microsoft Teams']
    const stopListening = vi.fn(() => {
      listening = false
    })
    const notify = vi.fn()

    const ctrl = createSmartAutoStopController({
      getConfig: () => CONFIG,
      isListening: () => listening,
      probeOpenWindowTitles: () => openWindows,
      stopListening,
      notify,
      now: () => now
    })

    ctrl.noteListeningChange(true, now)
    await ctrl.poll()
    expect(ctrl.getSessionState().hadCallWindow).toBe(true)

    // User drops out of Teams call (only idle Chat window remains)
    openWindows = ['Chat | Microsoft Teams']
    now += 10_000
    await ctrl.poll()
    expect(stopListening).not.toHaveBeenCalled()

    // Rejoins after 60s (< 90s grace): timer cancels
    openWindows = ['Chat | Microsoft Teams', 'Product Review | Microsoft Teams']
    now += 60_000
    await ctrl.poll()
    expect(stopListening).not.toHaveBeenCalled()

    // Drops out again and stays gone for full 90s
    openWindows = ['Chat | Microsoft Teams']
    now += 10_000
    await ctrl.poll()
    now += 80_000
    await ctrl.poll()
    expect(stopListening).not.toHaveBeenCalled()
    now += 10_000
    await ctrl.poll()
    expect(stopListening).toHaveBeenCalledTimes(1)
    expect(stopListening).toHaveBeenCalledWith('call_window_closed')
    expect(notify).toHaveBeenCalledWith('Métis stopped recording', 'Call window closed.')
  })

  it('does not falsely trigger call_window_closed on transient probe failure or null result', async () => {
    let now = 3_000_000
    let probe: () => readonly string[] | null = () => ['Zoom Meeting']
    const stopListening = vi.fn()

    const ctrl = createSmartAutoStopController({
      getConfig: () => CONFIG,
      isListening: () => true,
      probeOpenWindowTitles: () => probe(),
      stopListening,
      now: () => now
    })

    ctrl.noteListeningChange(true, now)
    await ctrl.poll()
    expect(ctrl.getSessionState().hadCallWindow).toBe(true)

    // Probe fails / returns null for 2 minutes (longer than 90s grace): must NOT stop
    probe = () => null
    now += 120_000
    await ctrl.poll()
    expect(stopListening).not.toHaveBeenCalled()
  })

  it('stops on calendar_ended_quiet after scheduled end + quiet, but never cuts off active overrun speech', async () => {
    let now = 4_000_000
    const endsAt = now + 30 * 60_000
    let listening = true
    const stopListening = vi.fn(() => {
      listening = false
    })

    const ctrl = createSmartAutoStopController({
      getConfig: () => ({ ...CONFIG, silenceStopMinutes: 15 }),
      isListening: () => listening,
      probeOpenWindowTitles: () => null,
      getLinkedCalendar: () => ({ title: 'Design Review', endsAt }),
      stopListening,
      now: () => now
    })

    ctrl.noteListeningChange(true, now)

    // Meeting runs 5 min over and people are still speaking: must NOT stop
    now = endsAt + 5 * 60_000
    ctrl.noteSpeechActivity(now - 3_000)
    await ctrl.poll()
    expect(stopListening).not.toHaveBeenCalled()

    // Now goes quiet for 10s (starts 120s calendar quiet grace) + 120s more: stops cleanly
    now += 15_000
    await ctrl.poll()
    expect(stopListening).not.toHaveBeenCalled()
    now += 120_000
    await ctrl.poll()
    expect(stopListening).toHaveBeenCalledWith('calendar_ended_quiet')
  })

  it('resets cleanly across consecutive meetings and respects smartAutoStop=false', async () => {
    let now = 5_000_000
    let listening = true
    let cfg: MeetingDetectionConfig = { ...CONFIG, smartAutoStop: false }
    const stopListening = vi.fn(() => {
      listening = false
    })

    const ctrl = createSmartAutoStopController({
      getConfig: () => cfg,
      isListening: () => listening,
      probeOpenWindowTitles: () => null,
      stopListening,
      now: () => now
    })

    ctrl.noteListeningChange(true, now)
    now += 10 * 60_000
    await ctrl.poll()
    expect(stopListening).not.toHaveBeenCalled()

    // Enable Smart Auto-Stop for meeting 1 -> triggers once
    cfg = { ...CONFIG, smartAutoStop: true }
    ctrl.noteListeningChange(false, now)
    ctrl.noteListeningChange(true, now)
    now += 5 * 60_000
    await ctrl.poll()
    expect(stopListening).toHaveBeenCalledTimes(1)

    // Start meeting 2 -> fresh silence timer triggers again after 5 min
    listening = true
    ctrl.noteListeningChange(false, now)
    ctrl.noteListeningChange(true, now)
    now += 5 * 60_000
    await ctrl.poll()
    expect(stopListening).toHaveBeenCalledTimes(2)
  })

  it('formats clear notification copy for every stop reason', () => {
    expect(formatAutoStopNotification('continuous_silence_failsafe', { silenceStopMinutes: 5 }).body).toContain('5 min')
    expect(formatAutoStopNotification('call_window_closed', { silenceStopMinutes: 5 }).body).toContain('Call window')
    expect(formatAutoStopNotification('calendar_ended_quiet', { silenceStopMinutes: 5 }).body).toContain('Scheduled')
  })
})
