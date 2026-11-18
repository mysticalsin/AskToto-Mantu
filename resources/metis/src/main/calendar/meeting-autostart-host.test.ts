import { describe, expect, it, vi } from 'vitest'

vi.mock('../platform-perms', () => ({
  getNativeSpeechPermissions: () => ({ microphone: 'granted', screenRecording: 'granted' })
}))
vi.mock('../infra/scheduler/autostart-deadline', () => ({ scheduleAutoStartDeadline: () => () => {} }))
vi.mock('../logger', () => ({ mainLog: { warn: vi.fn() } }))
vi.mock('../quiet-output', () => ({ showQuietNotification: vi.fn() }))
vi.mock('../store', () => ({ getSettings: () => ({ meetingAutoRecord: true, audioSource: 'mic' }) }))

import { createMeetingAutoStartHost } from './meeting-autostart-host'

describe('createMeetingAutoStartHost', () => {
  it('keeps meeting alerts quiet once a recording is noted', () => {
    const host = createMeetingAutoStartHost({
      isRecording: () => false,
      isSpeechLeaseActive: () => false,
      toggleListen: () => {},
      reveal: () => {}
    })
    expect(host.alertsQuiet()).toBe(false)
    host.noteListening(true)
    expect(host.alertsQuiet()).toBe(true)
  })
})
