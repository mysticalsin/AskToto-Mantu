import type { PermissionStatus } from '@shared/ipc'
import { requireAuth } from '../auth'
import { getNativeSpeechPermissions } from '../platform-perms'
import { scheduleAutoStartDeadline } from '../infra/scheduler/autostart-deadline'
import { mainLog } from '../logger'
import { showQuietNotification } from '../quiet-output'
import { getSettings } from '../store'
import type { MeetingCountdownIpcDeps } from '../ipc/meeting-countdown-ipc'
import type { MeetingAlertDeps } from './meeting-alert'
import { createMeetingAutoStart } from './meeting-autostart'
import { createRecordingQuiet } from './recording-quiet'

type QuietNotification = Parameters<typeof showQuietNotification>[0]

export interface MeetingAutoStartHost {
  isRecording: () => boolean
  isSpeechLeaseActive: () => boolean
  /** The trusted record-shortcut path: starts when idle, stops while recording. */
  toggleListen: () => void
  /** Reveals the overlay without taking focus. */
  reveal: () => void
  /** The overlay countdown channels: its answers come in over ipc, the countdown goes out through send. */
  ipc?: Pick<MeetingCountdownIpcDeps, 'ipcMain' | 'assertMainWindow'>
  send?: (channel: string, payload: unknown) => void
  /** Defaults to the running platform. */
  platform?: NodeJS.Platform
}

/**
 * The Electron side of meeting auto record: reads the setting and the OS permissions, starts through the record
 * shortcut path and tells the owner with a notification that is never held back (the start is never silent).
 */
export function createMeetingAutoStartHost(host: MeetingAutoStartHost): ReturnType<typeof createMeetingAutoStart> & {
  enabled: () => boolean
  /** The recording state changed (setListeningActive). */
  noteListening: (on: boolean) => void
  /** A recording runs or stopped under 2.5 s ago: meeting alerts stay quiet. */
  alertsQuiet: () => boolean
  /** The three meeting alert deps that belong to auto record, ready to spread into the notifier. */
  alertWiring: Pick<MeetingAlertDeps, 'quiet' | 'autoStartEnabled' | 'onEventStart'>
} {
  const quiet = createRecordingQuiet(Date.now)
  const enabled = (): boolean => getSettings().meetingAutoRecord
  /** True when the notification reached the OS: it is never held back, but it is dropped where unsupported. */
  const notify = (title: string, body: string, extra: Partial<QuietNotification> = {}): boolean => {
    try {
      return showQuietNotification({ title, body, directRequest: true, onClick: host.reveal, ...extra }) === 'allow'
    } catch {
      /* notifications may be blocked by the OS */
      return false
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
    countdown: (subject, cancel) => {
      // Action buttons exist on macOS only; elsewhere the click is the Cancel.
      const buttons = process.platform === 'darwin'
      return notify(`Recording starts in 5 s: ${subject}`, buttons ? 'Press Cancel to skip it.' : 'Click to cancel.', {
        ...(buttons ? { actions: [{ text: 'Cancel' }], onAction: cancel } : { onClick: cancel })
      })
    },
    signedIn: requireAuth,
    notifyBlocked: () =>
      notify(
        'Métis could not auto record',
        'Allow microphone access in System Settings to record meetings automatically.'
      )
  })
  return {
    enabled,
    ...controller,
    noteListening: (on) => {
      quiet.note(on)
      if (on) controller.noteRecording()
      else controller.noteStopped()
    },
    alertsQuiet: quiet.quiet,
    alertWiring: { quiet: quiet.quiet, autoStartEnabled: enabled, onEventStart: controller.onEventStart }
  }
}
