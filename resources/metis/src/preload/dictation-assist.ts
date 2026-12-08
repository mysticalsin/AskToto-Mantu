import type { IpcRenderer } from 'electron'
import {
  DICTATION_ASSIST_IPC,
  EMPTY_VOICE_INSIGHTS,
  RecoverableClipListSchema,
  RetranscribeClipReplySchema,
  TransformSelectionReplySchema,
  VoiceInsightsSummarySchema,
  type RecoverableClipList,
  type RetranscribeClipReply,
  type RetranscribeClipRequest,
  type TransformSelectionReply,
  type TransformSelectionRequest,
  type VoiceInsightsSummaryView
} from '../shared/dictation-assist'

export interface DictationAssistPreloadApi {
  listRecoverableClips(): Promise<RecoverableClipList>
  retranscribeLastClip(req?: RetranscribeClipRequest): Promise<RetranscribeClipReply>
  getVoiceInsights(): Promise<VoiceInsightsSummaryView>
  transformSelection(req: TransformSelectionRequest): Promise<TransformSelectionReply>
}

export function createDictationAssistPreloadApi(ipc: Pick<IpcRenderer, 'invoke'>): {
  dictationAssist: DictationAssistPreloadApi
} {
  return {
    dictationAssist: {
      async listRecoverableClips() {
        try {
          const parsed = RecoverableClipListSchema.safeParse(
            await ipc.invoke(DICTATION_ASSIST_IPC.listRecoverableClips)
          )
          return parsed.success ? parsed.data : { clips: [] }
        } catch {
          return { clips: [] }
        }
      },
      async retranscribeLastClip(req = {}) {
        try {
          const parsed = RetranscribeClipReplySchema.safeParse(
            await ipc.invoke(DICTATION_ASSIST_IPC.retranscribeLastClip, req)
          )
          return parsed.success ? parsed.data : { ok: false, clipId: '', reason: 'invalid_reply' }
        } catch {
          return { ok: false, clipId: '', reason: 'ipc_error' }
        }
      },
      async getVoiceInsights() {
        try {
          const parsed = VoiceInsightsSummarySchema.safeParse(
            await ipc.invoke(DICTATION_ASSIST_IPC.getVoiceInsights)
          )
          return parsed.success ? parsed.data : EMPTY_VOICE_INSIGHTS
        } catch {
          return EMPTY_VOICE_INSIGHTS
        }
      },
      async transformSelection(req) {
        try {
          const parsed = TransformSelectionReplySchema.safeParse(
            await ipc.invoke(DICTATION_ASSIST_IPC.transformSelection, req)
          )
          return parsed.success
            ? parsed.data
            : { ok: false, text: req.selection, mode: 'none', reason: 'invalid_reply' }
        } catch {
          return { ok: false, text: req.selection, mode: 'none', reason: 'ipc_error' }
        }
      }
    }
  }
}
