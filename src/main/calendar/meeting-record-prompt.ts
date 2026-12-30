import type { BrowserWindow } from 'electron'
import { IPC, type CalendarEvent } from '@shared/ipc'
import type { MeetingRecordPromptPayload } from '@shared/meeting-record-prompt'
import { showQuietNotification } from '../quiet-output'
import { MEETING_NOTICE_HOLD_MS, noticeSubject } from './notice-subject'

export interface MeetingRecordPromptHost {
  isRecording: () => boolean
  getWindow: () => BrowserWindow | null
  onboardingDone: () => boolean
  startRecording: () => void
  reveal: () => void
}

/**
 * Ask the user whether to record a meeting that just started while Auto record meetings is OFF.
 * Sends both an interactive OS notification (with Record / Not now actions on macOS and click-to-reveal
 * on Windows) and an in-app overlay prompt so OS Focus / Do Not Disturb never hides the prompt.
 */
export function sendMeetingRecordPrompt(ev: CalendarEvent, host: MeetingRecordPromptHost, nowMs = Date.now()): boolean {
  if (host.isRecording()) return false
  const subject = (ev.subject || 'Meeting').trim() || 'Meeting'
  // The card sits on screen like a notice, so it follows the same rule for what it may name.
  const shown = noticeSubject({ ...ev, subject })
  const payload: MeetingRecordPromptPayload = {
    meetingKey: `${shown}@${ev.start}`,
    subject: shown,
    startIso: ev.start,
    promptedAtMs: nowMs
  }
  const targetWin = host.getWindow()
  if (targetWin && !targetWin.isDestroyed() && host.onboardingDone()) {
    try {
      targetWin.webContents.send(IPC.meetingRecordPrompt, payload)
      if (!targetWin.isVisible()) host.reveal()
    } catch {
      /* renderer may be reloading */
    }
  }
  try {
    showQuietNotification({
      title: 'Meeting starting now',
      body: `${shown}. Start recording?`,
      heldForMs: MEETING_NOTICE_HOLD_MS,
      onClick: () => host.reveal(),
      actions: [{ text: 'Record' }, { text: 'Not now' }],
      onAction: (index) => {
        if (index === 0 && !host.isRecording()) host.startRecording()
      }
    })
  } catch {
    /* notifications may be blocked by the OS; the in-app prompt still covers the user */
  }
  return true
}
