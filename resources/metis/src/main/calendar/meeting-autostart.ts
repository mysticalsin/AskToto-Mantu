import type { CalendarEvent, PermissionStatus } from '@shared/ipc'

/** How early before its start, and how long after it, a calendar meeting may still auto start. */
export const AUTOSTART_EARLY_MS = 5_000
export const AUTOSTART_GRACE_MS = 5 * 60_000

export interface MeetingAutoStartDeps {
  now: () => number
  enabled: () => boolean
  isRecording: () => boolean
  /** A dictation, voice command or conversation lease holds the microphone. */
  isSpeechLeaseActive: () => boolean
  permissions: () => { microphone: PermissionStatus; screenRecording: PermissionStatus; needsScreen: boolean }
  start: () => void
  notifyStarted: (subject: string) => void
  notifyBlocked: () => void
}

export function eligibleForAutoStart(_ev: CalendarEvent, _now: number): boolean {
  return false
}

export function createMeetingAutoStart(_deps: MeetingAutoStartDeps): {
  onEventStart: (ev: CalendarEvent) => void
  noteStopped: () => void
} {
  return { onEventStart: () => {}, noteStopped: () => {} }
}
