import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import {
  DICTATION_ASSIST_IPC,
  EMPTY_VOICE_INSIGHTS,
  TransformSelectionRequestSchema,
  type TransformSelectionReply,
  type VoiceInsightsSummaryView
} from '@shared/dictation-assist'
import { transformSelectedText, type SelectionLlmRequest, type VoiceInsightsStore } from '../features/dictation'
import type { AuthorizeSender, SenderEventLike } from './sender-auth'

export interface DictationAssistIpcDeps {
  readonly ipcMain: Pick<IpcMain, 'handle'>
  readonly authorizeSender: AuthorizeSender
  readonly requireAuth: () => boolean
  readonly voiceInsights: Pick<VoiceInsightsStore, 'getSummary'>
  readonly llmTransform?: (request: SelectionLlmRequest) => Promise<string>
}

/**
 * Renderer IPC for dictation assist capabilities:
 *  - `getVoiceInsights` (R16)
 *  - `transformSelection` (R13)
 *
 * Every handler sits behind `authorizeSender` (main-window top-frame) and `requireAuth()`,
 * validates payloads with Zod, and returns typed, content-safe fallbacks on refusal or error.
 */
export function registerDictationAssistIpc(deps: DictationAssistIpcDeps): void {
  const guard = (event: IpcMainInvokeEvent, surface: string): boolean => {
    deps.authorizeSender(event as unknown as SenderEventLike, {
      surface: `dictation.assist.${surface}`,
      requireOwner: false,
      allowedFrames: 'main-window-top'
    })
    return deps.requireAuth()
  }

  deps.ipcMain.handle(DICTATION_ASSIST_IPC.getVoiceInsights, async (event): Promise<VoiceInsightsSummaryView> => {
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
  })

  deps.ipcMain.handle(
    DICTATION_ASSIST_IPC.transformSelection,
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
