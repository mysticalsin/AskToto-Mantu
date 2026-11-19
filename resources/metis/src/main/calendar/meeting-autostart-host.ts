import { app, powerMonitor } from 'electron'
import type { CalendarEvent, PermissionStatus } from '@shared/ipc'
import { MEETING_COUNTDOWN_IPC } from '@shared/meeting-countdown'
import { requireAuth } from '../auth'
import { getNativeSpeechPermissions } from '../platform-perms'
import { scheduleAutoStartDeadline } from '../infra/scheduler/autostart-deadline'
import { mainLog } from '../logger'
import { QA_IDENTITY_BUILD } from '../qa-identity'
import { isScreenSharing, showQuietNotification } from '../quiet-output'
import { getSettings } from '../store'
import { registerMeetingCountdownIpc, type MeetingCountdownIpcDeps } from '../ipc/meeting-countdown-ipc'
import { qaMeetingCountdownEnabled, registerMeetingCountdownQaIpc } from '../ipc/meeting-countdown-qa'
import type { MeetingAlertDeps } from './meeting-alert'
import {
  AUTOSTART_CONFIRM_MS,
  AUTOSTART_COUNTDOWN_MS,
  AUTOSTART_MAX_IDLE_S,
  createMeetingAutoStart
} from './meeting-autostart'
import { createRecordingQuiet } from './recording-quiet'

type QuietNotification = Parameters<typeof showQuietNotification>[0]
type OsNotice = { close(): void }

/** The part of Electron's powerMonitor the countdown uses. */
export interface ScreenPower {
  getSystemIdleState: (idleThresholdSeconds: number) => string
  /** Seconds since the last keyboard or mouse input. */
  getSystemIdleTime: () => number
  on(event: 'lock-screen', listener: () => void): unknown
  on(event: 'suspend', listener: () => void): unknown
}

/** Electron's own monitor, looked up when used: it exists only once the app is ready (and not in unit tests). */
const systemPower = (): ScreenPower | undefined => {
  try {
    return powerMonitor
  } catch {
    return undefined
  }
}

export interface MeetingAutoStartHost {
  isRecording: () => boolean
  isSpeechLeaseActive: () => boolean
  /** The trusted record-shortcut path: starts when idle, stops while recording. */
  toggleListen: () => void
  /** Reveals the overlay without taking focus. */
  reveal: () => void
  /** What the overlay shows now: nothing, the bar, or the Settings surface (a countdown must not close that). */
  surface: () => 'hidden' | 'bar' | 'settings'
  /** The overlay countdown channels: its answers come in over ipc, the countdown goes out through send. */
  ipc: Pick<MeetingCountdownIpcDeps, 'ipcMain' | 'assertMainWindow'>
  send: (channel: string, payload: unknown) => void
  /** The countdown pin of the overlay surface (right-edge-session.ts): held while a countdown is on screen. */
  pin?: { hold: (on: boolean) => void; held: () => boolean }
  /** The system power monitor. Defaults to Electron's; a locked screen or a sleep ends the countdown as a Cancel. */
  power?: ScreenPower
}

/** The made-up meeting of the QA countdown trigger: it begins now and has attendees and a join link. */
const qaMeeting = (): CalendarEvent => ({
  subject: 'QA test meeting',
  start: new Date().toISOString(),
  end: new Date(Date.now() + 30 * 60_000).toISOString(),
  allDay: false,
  online: true,
  attendees: 2
})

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
  // The countdown that just ran out. A Cancel pressed in its last moments reaches main after it ended, so the overlay's
  // Cancel keeps reaching it for AUTOSTART_CONFIRM_MS, or until the next countdown.
  let lastEnded: { id: string; cancel: () => void; forget: () => void } | null = null
  const forgetEnded = (): void => {
    lastEnded?.forget()
    lastEnded = null
  }
  // The 'started recording' notice, kept so its Stop handler is not collected; dropped when the recording stops.
  let startedNotice: OsNotice | null = null
  // Stops watching the overlay that confirmed the countdown (set once the ipc is registered).
  let stopWatching = (): void => {}
  let seq = 0
  // A locked screen, or one that powered off unlocked, counts as on screen to the window and the renderer, so nobody
  // being there is asked of the OS: locked, or no input for AUTOSTART_MAX_IDLE_S.
  const locked = (): boolean => {
    try {
      const power = host.power ?? systemPower()
      return power?.getSystemIdleState(1) === 'locked' || (power?.getSystemIdleTime() ?? 0) >= AUTOSTART_MAX_IDLE_S
    } catch {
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
    // OS notices never carry the meeting: screen-share detection is not wired, so a notice could land on a shared
    // screen. The subject appears only inside the overlay, which content protection keeps out of captures.
    notifyStarted: (_subject, stop) =>
      notify('Métis started recording', 'Click to open Métis.', {
        // Only macOS is known to draw the action button.
        ...(process.platform === 'darwin' ? { actions: [{ text: 'Stop' }], onAction: stop } : {}),
        onCreated: (n) => {
          startedNotice = n
        }
      }),
    stillShown: () => host.surface() !== 'hidden' && (host.pin?.held() ?? true) && !locked(),
    screenLocked: locked,
    countdown: (subject, cancel) => {
      // The overlay names the meeting only while content protection keeps it out of captures, and nothing is shared.
      const named = getSettings().contentProtection && !isScreenSharing()
      const current = { id: `meeting-countdown-${++seq}`, cancel, os: null as OsNotice | null }
      forgetEnded()
      active = current
      try {
        // The Settings surface stays as it is: the countdown shows on it. Anything still hidden after the reveal
        // cannot show a countdown, so there is none and nothing starts.
        if (host.surface() !== 'settings') host.reveal()
        if (host.surface() === 'hidden') {
          active = null
          return false
        }
        host.send(MEETING_COUNTDOWN_IPC.show, {
          id: current.id,
          subject: named ? subject : null,
          seconds: AUTOSTART_COUNTDOWN_MS / 1000,
          endsAt: Date.now() + AUTOSTART_COUNTDOWN_MS
        })
      } catch {
        active = null
        return false
      }
      // The overlay stays pinned open until the countdown ends: no automatic park may take the Cancel away.
      host.pin?.hold(true)
      // Only macOS is known to draw the action button; elsewhere the click on the notice is the Cancel.
      const buttons = process.platform === 'darwin'
      notify('Recording starts in 5 s', buttons ? 'Press Cancel to skip it.' : 'Click to cancel.', {
        ...(buttons ? { actions: [{ text: 'Cancel' }], onAction: cancel } : { onClick: cancel }),
        onCreated: (n) => {
          if (active === current) current.os = n
          else n.close()
        }
      })
      return true
    },
    closeCountdown: () => {
      const ended = active
      active = null
      if (!ended) return
      host.pin?.hold(false)
      stopWatching()
      forgetEnded()
      lastEnded = {
        id: ended.id,
        cancel: ended.cancel,
        forget: scheduleAutoStartDeadline(() => {
          lastEnded = null
        }, AUTOSTART_CONFIRM_MS)
      }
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
    },
    notifyNotShown: () =>
      notify('Métis did not record this meeting', 'The recording countdown could not be shown. Click to open Métis.')
  })
  stopWatching = registerMeetingCountdownIpc({
    ...host.ipc,
    ack: (id) => {
      if (active?.id !== id) return false
      controller.noteCountdownShown()
      return true
    },
    cancel: (id) => {
      const target = active?.id === id ? active : lastEnded?.id === id ? lastEnded : null
      target?.cancel()
    },
    lost: (id) => {
      if (active?.id === id) controller.noteCountdownLost()
    },
    hidden: (id) => {
      if (active?.id === id) controller.noteCountdownHidden()
    }
  }).stopWatching
  // A lock or a sleep ends the countdown as a Cancel, acked or not. powerMonitor needs the app ready, which is later
  // than this host is created, so the hooks are registered then.
  const hookPower = (power: ScreenPower | undefined): void => {
    try {
      power?.on('lock-screen', controller.noteScreenUnavailable)
      power?.on('suspend', controller.noteScreenUnavailable)
    } catch (error) {
      mainLog.warn('[meeting-autostart] lock and suspend hooks not registered:', error)
    }
  }
  try {
    if (host.power) hookPower(host.power)
    else void app.whenReady().then(() => hookPower(systemPower()))
  } catch {
    /* no app object (unit tests): there is no system monitor to hook */
  }
  // QA identity builds only (a compile-time literal, so shipping bytes drop this and its module): the real countdown
  // path with a made-up meeting. It needs auto record on and mic access.
  if (
    QA_IDENTITY_BUILD &&
    qaMeetingCountdownEnabled({ qaIdentity: QA_IDENTITY_BUILD, packaged: app.isPackaged, env: process.env })
  )
    registerMeetingCountdownQaIpc({ ...host.ipc, trigger: () => void controller.onEventStart(qaMeeting()) })
  return {
    enabled,
    ...controller,
    noteListening: (on) => {
      quiet.note(on)
      if (on) controller.noteRecording()
      else {
        controller.noteStopped()
        startedNotice?.close()
        startedNotice = null
      }
    },
    alertsQuiet: quiet.quiet,
    alertWiring: { quiet: quiet.quiet, autoStartEnabled: enabled, onEventStart: controller.onEventStart }
  }
}
