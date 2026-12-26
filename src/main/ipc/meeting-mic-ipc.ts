import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { MeetingMicCaptureConfirmRequestSchema, MeetingMicCaptureReleaseRequestSchema } from '@shared/input-session'
import type { MeetingMicCaptureGrant } from '@shared/input-session'
import { IPC, MeetingMicAdmissionRequestSchema } from '@shared/ipc'
import type { MeetingMicCaptureAuthority, MeetingMicCaptureFrame } from '../meeting-mic-capture-authority'
import {
  MEETING_START_ACTION,
  type MeetingStartActivationAuthority,
  type MeetingStartActivationFrame
} from '../meeting-start-activation-authority'
import { type MeetingStartAudit, type MeetingStartReason, recordMeetingStart } from '../meeting-start-audit'

export interface MeetingMicIpcDependencies {
  ipcMain: Pick<IpcMain, 'handle'>
  assertMainWindow: (event: IpcMainInvokeEvent) => void
  requireAuth: () => boolean
  /** True once input admission is closing for quit; no new capture or activation is admitted. */
  isInputClosing: () => boolean
  /** True only after the suspend and lock-screen revocation hooks are installed. */
  isCaptureLifecycleReady: () => boolean
  /** True when the main window exists, is not destroyed, and is visible. */
  isMainWindowVisible: () => boolean
  activationFrameFromEvent: (event: IpcMainInvokeEvent) => MeetingStartActivationFrame | null
  activation: Pick<MeetingStartActivationAuthority, 'mint' | 'hasPending' | 'revokeAll'> &
    Partial<Pick<MeetingStartActivationAuthority, 'mintDenial'>>
  /** Content-free Start diagnostics (stage, outcome, reason code). Defaults to the audit-log recorder. */
  startAudit?: MeetingStartAudit
  capture: Pick<MeetingMicCaptureAuthority, 'admit' | 'confirm' | 'release'>
  /** After a confirmed microphone grant, main may advance admitting to capturing. */
  onCapturing?: (startedAt: number) => void
  /** The renderer's own start path is under way (a click observed, or a start asking for its grant). */
  onStartRequested?: () => void
}

function captureFrameFromEvent(event: IpcMainInvokeEvent): MeetingMicCaptureFrame | null {
  const frame = event.senderFrame
  if (!frame) return null
  return {
    webContentsId: event.sender.id,
    isTopFrame: frame.parent === null,
    url: frame.url
  }
}

/** Main-window meeting microphone admission and meeting-start activation handlers. */
export function registerMeetingMicIpc(deps: MeetingMicIpcDependencies): void {
  const startAudit = deps.startAudit ?? recordMeetingStart
  /** The first failing gate, in the order the gates run (auth is checked before closing or visibility state). */
  const activationBlock = (): MeetingStartReason | null => {
    if (!deps.requireAuth()) return 'not-authenticated'
    if (deps.isInputClosing()) return 'input-closing'
    if (!deps.isMainWindowVisible()) return 'window-not-visible'
    return null
  }

  deps.ipcMain.handle(IPC.meetingMicAdmission, (event, raw: unknown): MeetingMicCaptureGrant | null => {
    deps.assertMainWindow(event)
    const parsed = MeetingMicAdmissionRequestSchema.safeParse(raw)
    if (!parsed.success || deps.isInputClosing() || !deps.isCaptureLifecycleReady()) return null
    const frame = captureFrameFromEvent(event)
    if (!frame) return null
    return deps.capture.admit(frame, parsed.data.startedAt)
  })
  deps.ipcMain.handle(IPC.meetingStartActivationObserved, (event): boolean => {
    deps.assertMainWindow(event)
    const blocked = activationBlock()
    if (blocked) {
      startAudit('activation', 'denied', blocked)
      return false
    }
    const frame = deps.activationFrameFromEvent(event)
    if (!frame) {
      startAudit('activation', 'denied', 'no-frame')
      return false
    }
    const minted = deps.activation.mint(frame, MEETING_START_ACTION)
    if (minted) startAudit('activation', 'granted')
    else startAudit('activation', 'denied', deps.activation.mintDenial?.(frame, MEETING_START_ACTION) ?? 'refused')
    if (minted) deps.onStartRequested?.()
    return minted
  })
  deps.ipcMain.handle(IPC.meetingStartActivationReady, (event): boolean => {
    deps.assertMainWindow(event)
    const blocked = activationBlock()
    const frame = blocked ? null : deps.activationFrameFromEvent(event)
    const ready = frame ? deps.activation.hasPending(frame) : false
    // Only the denied fallback is worth a record: the common path never calls this handler at all.
    if (!ready) startAudit('activation-ready', 'denied', blocked ?? (frame ? 'no-pending-grant' : 'no-frame'))
    else deps.onStartRequested?.()
    return ready
  })
  deps.ipcMain.handle(IPC.meetingStartActivationCancel, (event): boolean => {
    deps.assertMainWindow(event)
    const frame = deps.activationFrameFromEvent(event)
    if (!frame) return false
    // Cancellation is owner/frame scoped by the surrounding main-window assertion and current top frame.
    if (!deps.activation.hasPending(frame)) return false
    deps.activation.revokeAll()
    return true
  })
  deps.ipcMain.handle(IPC.meetingMicCaptureConfirm, (event, raw: unknown): boolean => {
    deps.assertMainWindow(event)
    const parsed = MeetingMicCaptureConfirmRequestSchema.safeParse(raw)
    if (!parsed.success || deps.isInputClosing()) return false
    const frame = captureFrameFromEvent(event)
    if (!frame) return false
    const confirmed = deps.capture.confirm(frame, parsed.data.captureId, parsed.data.startedAt)
    if (confirmed) deps.onCapturing?.(parsed.data.startedAt)
    return confirmed
  })
  deps.ipcMain.handle(IPC.meetingMicCaptureRelease, (event, raw: unknown): boolean => {
    deps.assertMainWindow(event)
    const parsed = MeetingMicCaptureReleaseRequestSchema.safeParse(raw)
    if (!parsed.success) return false
    // Release is exact sender-owned cleanup; it never consults or mutates the meeting reservation.
    return deps.capture.release(event.sender.id, parsed.data.captureId)
  })
}
