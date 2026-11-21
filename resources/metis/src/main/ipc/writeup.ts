import { ipcMain } from 'electron'
import { IPC, WriteupSpanPayloadSchema, type AppleEngineStatus } from '@shared/ipc'
import { requireAuth } from '../auth'
import { auditLog } from '../logger'

type SenderCheck = (event: Electron.IpcMainInvokeEvent) => void

/**
 * Post-meeting write-up IPC (M2-0430): Settings' Apple engine status, and the renderer's content-free
 * latency spans. Every handler rejects a sender that is not the main window's top frame. A span is
 * audited only when signed in and only as a known span name with a millisecond count; anything else
 * is dropped, so no meeting content can reach the audit log through this channel.
 */
export function registerWriteupIpc(assertMainWindow: SenderCheck): void {
  ipcMain.handle(IPC.localAppleEngineStatus, (e) => {
    assertMainWindow(e)
    // No on-device engine ships: unsupported off macOS, unavailable on it.
    return Promise.resolve<AppleEngineStatus>(process.platform === 'darwin' ? 'unavailable' : 'unsupported')
  })
  ipcMain.handle(IPC.writeupSpan, (e, report: unknown) => {
    assertMainWindow(e)
    if (!requireAuth()) return
    const parsed = WriteupSpanPayloadSchema.safeParse(report)
    if (parsed.success) auditLog('writeup.span', { span: parsed.data.span, ms: parsed.data.ms })
  })
}
