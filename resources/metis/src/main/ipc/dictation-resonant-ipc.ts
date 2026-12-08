import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import {
  DICTATION_RESONANT_IPC,
  EMPTY_VOICE_INSIGHTS,
  RetranscribeClipRequestSchema,
  TransformSelectionRequestSchema,
  type RecoverableClipList,
  type RetranscribeClipReply,
  type TransformSelectionReply,
  type VoiceInsightsSummaryView
} from '@shared/dictation-resonant'
import {
  transformSelectedText,
  type ClipRecoveryStore,
  type SelectionLlmRequest,
  type VoiceInsightsStore
} from '../features/dictation'
import type { AuthorizeSender, SenderEventLike } from './sender-auth'

export interface DictationResonantIpcDeps {
  readonly ipcMain: Pick<IpcMain, 'handle'>
  readonly authorizeSender: AuthorizeSender
  readonly requireAuth: () => boolean
  readonly clipRecovery: Pick<ClipRecoveryStore, 'listRecoverableClips' | 'retranscribeClip'>
  readonly voiceInsights: Pick<VoiceInsightsStore, 'getSummary'>
  readonly transcribeClip?: (
    audio: Uint8Array,
    opts: { readonly engine: string; readonly language: string; readonly sampleRate: number }
  ) => Promise<string>
  readonly llmTransform?: (request: SelectionLlmRequest) => Promise<string>
}

const REFUSED_RETRANSCRIBE: RetranscribeClipReply = { ok: false, clipId: '', reason: 'refused' }

/**
 * Renderer IPC for Resonant dictation capabilities:
 *  - `retranscribeLastClip` (R15)
 *  - `listRecoverableClips` (R15)
 *  - `getVoiceInsights` (R16)
 *  - `transformSelection` (R13)
 *
 * Every handler sits behind `authorizeSender` (main-window top-frame) and `requireAuth()`,
 * validates payloads with Zod, and returns typed, content-safe fallbacks on refusal or error.
 */
export function registerDictationResonantIpc(deps: DictationResonantIpcDeps): void {
  const guard = (event: IpcMainInvokeEvent, surface: string): boolean => {
    deps.authorizeSender(event as unknown as SenderEventLike, {
      surface: `dictation.resonant.${surface}`,
      requireOwner: false,
      allowedFrames: 'main-window-top'
    })
    return deps.requireAuth()
  }

  deps.ipcMain.handle(
    DICTATION_RESONANT_IPC.listRecoverableClips,
    async (event): Promise<RecoverableClipList> => {
      if (!guard(event, 'listRecoverableClips')) return { clips: [] }
      try {
        const clips = await deps.clipRecovery.listRecoverableClips()
        return { clips }
      } catch {
        return { clips: [] }
      }
    }
  )

  deps.ipcMain.handle(
    DICTATION_RESONANT_IPC.retranscribeLastClip,
    async (event, raw?: unknown): Promise<RetranscribeClipReply> => {
      if (!guard(event, 'retranscribeLastClip')) return REFUSED_RETRANSCRIBE
      const parsed = RetranscribeClipRequestSchema.safeParse(raw ?? {})
      if (!parsed.success) return { ok: false, clipId: '', reason: 'invalid_request' }
      if (!deps.transcribeClip) return { ok: false, clipId: parsed.data.clipId ?? '', reason: 'unavailable' }

      try {
        let targetId = parsed.data.clipId
        if (!targetId) {
          const clips = await deps.clipRecovery.listRecoverableClips()
          const latest = clips.find((c) => c.hasAudio) ?? clips[0]
          if (!latest) return { ok: false, clipId: '', reason: 'not_found' }
          targetId = latest.id
        }
        return await deps.clipRecovery.retranscribeClip(targetId, {
          engine: parsed.data.engine,
          language: parsed.data.language,
          transcribeFn: deps.transcribeClip
        })
      } catch {
        return { ok: false, clipId: parsed.data.clipId ?? '', reason: 'transcribe_failed' }
      }
    }
  )

  deps.ipcMain.handle(
    DICTATION_RESONANT_IPC.getVoiceInsights,
    async (event): Promise<VoiceInsightsSummaryView> => {
      if (!guard(event, 'getVoiceInsights')) return EMPTY_VOICE_INSIGHTS
      try {
        const summary = await deps.voiceInsights.getSummary()
        return {
          ...summary,
          topApps: [...summary.topApps]
        }
      } catch {
        return EMPTY_VOICE_INSIGHTS
      }
    }
  )

  deps.ipcMain.handle(
    DICTATION_RESONANT_IPC.transformSelection,
    async (event, raw: unknown): Promise<TransformSelectionReply> => {
      if (!guard(event, 'transformSelection')) {
        return { ok: false, text: '', mode: 'none', reason: 'refused' }
      }
      const parsed = TransformSelectionRequestSchema.safeParse(raw)
      if (!parsed.success) {
        return { ok: false, text: '', mode: 'none', reason: 'invalid_request' }
      }
      try {
        const res = await transformSelectedText({
          selection: parsed.data.selection,
          instruction: parsed.data.instruction,
          beforeContext: parsed.data.beforeContext,
          afterContext: parsed.data.afterContext,
          llmTransform: deps.llmTransform
        })
        if (res.ok) {
          return res.mode === 'local'
            ? { ok: true, text: res.text, mode: 'local', action: res.action }
            : { ok: true, text: res.text, mode: 'semantic' }
        }
        return { ok: false, text: res.text, mode: res.mode, reason: res.reason }
      } catch {
        return { ok: false, text: parsed.data.selection, mode: 'none', reason: 'error' }
      }
    }
  )
}
