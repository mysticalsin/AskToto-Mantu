/** Renderer bridge for the feedback reporter. It carries the owner's words, never a path or a file. */
import type { IpcRenderer } from 'electron'
import {
  FEEDBACK_IPC,
  type FeedbackBeginResult,
  type FeedbackCrashOffer,
  type FeedbackDraftInput,
  type FeedbackOpenHint,
  type FeedbackPreviewResult,
  type FeedbackSendResult
} from '../shared/feedback-ipc'

type Unsub = () => void

export function createFeedbackPreloadApi(ipc: Pick<IpcRenderer, 'on' | 'removeListener' | 'invoke'>): {
  feedbackBegin(): Promise<FeedbackBeginResult>
  feedbackPreview(input: FeedbackDraftInput): Promise<FeedbackPreviewResult>
  feedbackSend(input: FeedbackDraftInput): Promise<FeedbackSendResult>
  feedbackSave(input: FeedbackDraftInput): Promise<FeedbackSendResult>
  feedbackCancel(input: { draftId: string }): Promise<FeedbackSendResult>
  feedbackCrashOffer(): Promise<FeedbackCrashOffer>
  feedbackCrashAck(): Promise<{ ok: boolean }>
  onFeedbackOpen(cb: (hint: FeedbackOpenHint) => void): Unsub
} {
  return {
    feedbackBegin: () => ipc.invoke(FEEDBACK_IPC.begin),
    feedbackPreview: (input) => ipc.invoke(FEEDBACK_IPC.preview, input),
    feedbackSend: (input) => ipc.invoke(FEEDBACK_IPC.send, input),
    feedbackSave: (input) => ipc.invoke(FEEDBACK_IPC.save, input),
    feedbackCancel: (input) => ipc.invoke(FEEDBACK_IPC.cancel, input),
    feedbackCrashOffer: () => ipc.invoke(FEEDBACK_IPC.crashOffer),
    feedbackCrashAck: () => ipc.invoke(FEEDBACK_IPC.crashAck),
    onFeedbackOpen: (cb) => {
      const handler = (_event: unknown, hint: FeedbackOpenHint): void => cb(hint)
      ipc.on(FEEDBACK_IPC.open, handler)
      return () => ipc.removeListener(FEEDBACK_IPC.open, handler)
    }
  }
}
