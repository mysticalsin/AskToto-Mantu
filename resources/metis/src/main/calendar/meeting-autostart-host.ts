import type { PermissionStatus } from '@shared/ipc'
import { getNativeSpeechPermissions } from '../platform-perms'
import { scheduleAutoStartDeadline } from '../infra/scheduler/autostart-deadline'
import { mainLog } from '../logger'
import { showQuietNotification } from '../quiet-output'
import { getSettings } from '../store'
import { createMeetingAutoStart } from './meeting-autostart'

type QuietNotification = Parameters<typeof showQuietNotification>[0]

export interface MeetingAutoStartHost {
  isRecording: () => boolean
  isSpeechLeaseActive: () => boolean
  /** The trusted record-shortcut path: starts when idle, stops while recording. */
  toggleListen: () => void
  /** Reveals the overlay without taking focus. */
  reveal: () => void
}

/**
 * The Electron side of meeting auto record: reads the setting and the OS permissions, starts through the record
 * shortcut path and tells the owner with a notification that is never held back (the start is never silent).
 */
export function createMeetingAutoStartHost(host: MeetingAutoStartHost): ReturnType<typeof createMeetingAutoStart> & {
  enabled: () => boolean
  /** The recording state changed (setListeningActive). */
  noteListening: (on: boolean) => void
} {
  const enabled = (): boolean => getSettings().meetingAutoRecord
  const notify = (title: string, body: string, extra: Partial<QuietNotification> = {}): void => {
    try {
      showQuietNotification({ title, body, directRequest: true, onClick: host.reveal, ...extra })
    } catch {
      /* notifications may be blocked by the OS */
    }
  }
  const controller = createMeetingAutoStart({
    now: Date.now,
    enabled,
    isRecording: host.isRecording,
    isSpeechLeaseActive: host.isSpeechLeaseActive,
    permissions: () => {
      const p = getNativeSpeechPermissions()
      // Windows has no queryable permission state; an unknown answer there is not a refusal.
      const settled = (s: PermissionStatus): PermissionStatus =>
        process.platform === 'win32' && s === 'unknown' ? 'not-required' : s
      return {
        microphone: settled(p.microphone),
        screenRecording: settled(p.screenRecording),
        needsScreen: getSettings().audioSource !== 'mic'
      }
    },
    start: host.toggleListen,
    stop: host.toggleListen,
    schedule: scheduleAutoStartDeadline,
    warn: (message) => mainLog.warn(message),
    notifyStarted: (subject, stop) =>
      notify('Métis started recording', `${subject}. Click to open Métis.`, {
        actions: [{ text: 'Stop' }],
        onAction: stop
      }),
    notifyBlocked: () =>
      notify(
        'Métis could not auto record',
        'Allow microphone access in System Settings to record meetings automatically.'
      )
  })
  return {
    enabled,
    ...controller,
    noteListening: (on) => (on ? controller.noteRecording() : controller.noteStopped())
  }
}

/**
 * Index's wiring for auto record: the record shortcut, the idle speech lease and a reveal that does not take focus.
 * The shortcut and the reveal run only when a meeting actually starts or the owner opens the notice.
 */
export function bindMeetingAutoStartHost(
  isMeetingListening: () => boolean,
  speechLeaseActive: () => boolean,
  sendHotkey: (action: 'toggle-listen') => void,
  reveal: (reason: 'notification-click', options: { focus: boolean }) => void
): ReturnType<typeof createMeetingAutoStartHost> {
  return createMeetingAutoStartHost({
    isRecording: () => isMeetingListening(),
    isSpeechLeaseActive: () => speechLeaseActive(),
    toggleListen: () => sendHotkey('toggle-listen'),
    reveal: () => reveal('notification-click', { focus: false })
  })
}
