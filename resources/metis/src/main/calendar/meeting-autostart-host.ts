import type { PermissionStatus } from '@shared/ipc'
import { MEETING_COUNTDOWN_IPC } from '@shared/meeting-countdown'
import { requireAuth } from '../auth'
import { getNativeSpeechPermissions } from '../platform-perms'
import { scheduleAutoStartDeadline } from '../infra/scheduler/autostart-deadline'
import { mainLog } from '../logger'
import { isScreenSharing, showQuietNotification } from '../quiet-output'
import { getSettings } from '../store'
import { registerMeetingCountdownIpc, type MeetingCountdownIpcDeps } from '../ipc/meeting-countdown-ipc'
import type { MeetingAlertDeps } from './meeting-alert'
import { AUTOSTART_COUNTDOWN_MS, createMeetingAutoStart } from './meeting-autostart'
import { createRecordingQuiet } from './recording-quiet'

type QuietNotification = Parameters<typeof showQuietNotification>[0]
type OsNotice = { close(): void }

export interface MeetingAutoStartHost {
  isRecording: () => boolean
  isSpeechLeaseActive: () => boolean
  /** The trusted record-shortcut path: starts when idle, stops while recording. */
  toggleListen: () => void
  /** Reveals the overlay without taking focus. */
  reveal: () => void
  /** The overlay countdown channels: its answers come in over ipc, the countdown goes out through send. */
  ipc: Pick<MeetingCountdownIpcDeps, 'ipcMain' | 'assertMainWindow'>
  send: (channel: string, payload: unknown) => void
}

/**
 * The Electron side of meeting auto record: reads the setting and the OS permissions, starts through the record
 * shortcut path and tells the owner. The countdown before a start is shown on the overlay, a surface Métis controls,
 * and only a countdown the overlay confirmed it rendered lets the start run. The OS notification is a second channel
 * (it can be off, or hidden by Focus), never held back and never counted on.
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
  // The countdown on screen now, and the OS notice that mirrors it. Kept so the notice is closed when it ends and
  // its Cancel action keeps a live reference until then.
  let active: { id: string; cancel: () => void; os: OsNotice | null } | null = null
  let seq = 0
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
      notify('Métis started recording', `${isScreenSharing() ? '' : `${subject}. `}Click to open Métis.`, {
        actions: [{ text: 'Stop' }],
        onAction: stop
      }),
    countdown: (subject, cancel) => {
      // Nothing shared on screen names the meeting.
      const named = !isScreenSharing()
      const current = { id: `meeting-countdown-${++seq}`, cancel, os: null as OsNotice | null }
      active = current
      try {
        host.reveal()
        host.send(MEETING_COUNTDOWN_IPC.show, {
          id: current.id,
          subject: named ? subject : null,
          seconds: AUTOSTART_COUNTDOWN_MS / 1000
        })
      } catch {
        active = null
        return false
      }
      // Action buttons exist on macOS and Windows; elsewhere the click is the Cancel.
      const buttons = process.platform === 'darwin' || process.platform === 'win32'
      notify(
        named ? `Recording starts in 5 s: ${subject}` : 'Recording starts in 5 s',
        buttons ? 'Press Cancel to skip it.' : 'Click to cancel.',
        {
          ...(buttons ? { actions: [{ text: 'Cancel' }], onAction: cancel } : { onClick: cancel }),
          onCreated: (n) => {
            if (active === current) current.os = n
            else n.close()
          }
        }
      )
      return true
    },
    closeCountdown: () => {
      const ended = active
      active = null
      if (!ended) return
      try {
        ended.os?.close()
        host.send(MEETING_COUNTDOWN_IPC.end, ended.id)
      } catch {
        /* the notice may already be gone */
      }
    },
    signedIn: requireAuth,
    notifyBlocked: () => {
      const settings = process.platform === 'win32' ? 'Windows Settings' : 'System Settings'
      notify('Métis could not auto record', `Allow microphone access in ${settings} to record meetings automatically.`)
    }
  })
  registerMeetingCountdownIpc({
    ...host.ipc,
    ack: (id) => {
      if (active?.id === id) controller.noteCountdownShown()
    },
    cancel: (id) => {
      if (active?.id === id) active.cancel()
    }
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
