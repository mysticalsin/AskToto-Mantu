import type { IpcRenderer } from 'electron'
import type { AskResult, CaptureRightKind, ScreenTestResult } from '../shared/capture-rights'

/**
 * The one guided permissions flow's bridge. Channel names are literals (equal to CAPTURE_RIGHTS_IPC, pinned by a
 * test) because a value import shared with the main preload would split a chunk a sandboxed preload cannot load.
 */
export function createCaptureRightsPreloadApi(ipc: Pick<IpcRenderer, 'invoke'>) {
  return {
    /** Raise the system prompt or open the exact pane for one right; main decides which. */
    captureRightAsk: (kind: CaptureRightKind): Promise<AskResult> => ipc.invoke('captureRights:ask', kind),
    /** One small frame, judged in main: passed, failed (black or blank) or blocked. Nothing is kept. */
    captureRightTestScreen: (): Promise<ScreenTestResult> => ipc.invoke('captureRights:testScreen')
  }
}
