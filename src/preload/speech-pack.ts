import { IPC } from '../shared/ipc'
import type { WhisperDeviceTierState } from '../shared/whisper-device-tier'
import { SPEECH_MODELS_CHANNEL, type SpeechModelAction, type SpeechModelsReply } from '../shared/speech-model-cards'
import type { SpeechModelId } from '../shared/speech-model-table'
import {
  SpeechPackActionRequestSchema,
  SpeechPackActionResultSchema,
  SpeechPackInstallWithPlanRequestSchema,
  SpeechPackInstallWithPlanResultSchema,
  SpeechPackPlanPreviewRequestSchema,
  SpeechPackPlanPreviewResultSchema,
  SpeechPackProgressSchema,
  SpeechPackSnapshotSchema,
  type SpeechPackActionRequest,
  type SpeechPackActionResult,
  type SpeechPackInstallWithPlanRequest,
  type SpeechPackInstallWithPlanResult,
  type SpeechPackPlanPreviewRequest,
  type SpeechPackPlanPreviewResult,
  type SpeechPackProgress,
  type SpeechPackSnapshot
} from '../shared/speech-pack'

export function createSpeechPackBridge(transport: {
  invoke: (channel: string, payload?: unknown) => Promise<unknown>
  subscribe: (channel: string, callback: (payload: unknown) => void) => () => void
}) {
  const invoke = async (channel: string, payload?: unknown): Promise<unknown> => {
    try {
      return payload === undefined ? await transport.invoke(channel) : await transport.invoke(channel, payload)
    } catch {
      throw new Error('Invalid speech pack response')
    }
  }
  return {
    async speechPackState(): Promise<SpeechPackSnapshot> {
      const result = SpeechPackSnapshotSchema.safeParse(await invoke(IPC.speechPackState))
      if (!result.success) throw new Error('Invalid speech pack response')
      return result.data
    },
    async speechPackAction(request: SpeechPackActionRequest): Promise<SpeechPackActionResult> {
      const parsed = SpeechPackActionRequestSchema.safeParse(request)
      if (!parsed.success) return { ok: false, reason: 'invalid-request' }
      const result = SpeechPackActionResultSchema.safeParse(await invoke(IPC.speechPackAction, parsed.data))
      if (!result.success) throw new Error('Invalid speech pack response')
      return result.data
    },
    async speechPackPlanPreview(request: SpeechPackPlanPreviewRequest): Promise<SpeechPackPlanPreviewResult> {
      const parsed = SpeechPackPlanPreviewRequestSchema.safeParse(request)
      if (!parsed.success) return { ok: false, reason: 'invalid-request' }
      const result = SpeechPackPlanPreviewResultSchema.safeParse(await invoke(IPC.speechPackPlanPreview, parsed.data))
      if (!result.success) throw new Error('Invalid speech pack response')
      return result.data
    },
    async speechPackInstallWithPlan(
      request: SpeechPackInstallWithPlanRequest
    ): Promise<SpeechPackInstallWithPlanResult> {
      const parsed = SpeechPackInstallWithPlanRequestSchema.safeParse(request)
      if (!parsed.success) return { ok: false, reason: 'invalid-request' }
      const result = SpeechPackInstallWithPlanResultSchema.safeParse(
        await invoke(IPC.speechPackInstallWithPlan, parsed.data)
      )
      if (!result.success) throw new Error('Invalid speech pack response')
      return result.data
    },
    onSpeechPackProgress(callback: (payload: SpeechPackProgress) => void): () => void {
      return transport.subscribe(IPC.speechPackProgress, (payload) => {
        const result = SpeechPackProgressSchema.safeParse(payload)
        if (result.success) callback(result.data)
      })
    },
    speechModels(request?: { action: SpeechModelAction | 'pace'; id?: SpeechModelId }): Promise<SpeechModelsReply> {
      return transport.invoke(SPEECH_MODELS_CHANNEL, request) as Promise<SpeechModelsReply>
    },
    whisperTierState(): Promise<WhisperDeviceTierState> {
      return transport.invoke(IPC.whisperTierState) as Promise<WhisperDeviceTierState>
    },
    whisperTierInstall(options?: {
      target?: 'whisper' | 'voxtral' | 'cohere'
      automatic?: boolean
    }): Promise<{ ok: boolean; state?: WhisperDeviceTierState; error?: string }> {
      const invokeInstall = options
        ? transport.invoke(IPC.whisperTierInstall, options)
        : transport.invoke(IPC.whisperTierInstall)
      return invokeInstall as Promise<{
        ok: boolean
        state?: WhisperDeviceTierState
        error?: string
      }>
    },
    whisperTierRemove(options?: {
      target?: 'whisper' | 'voxtral' | 'cohere'
    }): Promise<{ ok: boolean; state?: WhisperDeviceTierState; error?: string }> {
      const invokeRemove = options
        ? transport.invoke(IPC.whisperTierRemove, options)
        : transport.invoke(IPC.whisperTierRemove)
      return invokeRemove as Promise<{
        ok: boolean
        state?: WhisperDeviceTierState
        error?: string
      }>
    },
    whisperSherpaFeed(
      samples: Float32Array,
      speaker: string,
      startedAt?: number,
      partial?: boolean,
      language?: string
    ): Promise<
      string | { text: string; name?: string; echo?: boolean; cluster?: string; separation?: 'warming' | 'unavailable' }
    > {
      return transport.invoke(IPC.whisperSherpaFeed, {
        samples,
        speaker,
        startedAt,
        ...(partial ? { partial: true } : {}),
        ...(language ? { language } : {})
      }) as Promise<
        | string
        | { text: string; name?: string; echo?: boolean; cluster?: string; separation?: 'warming' | 'unavailable' }
      >
    },
    cohereSherpaFeed(
      samples: Float32Array,
      speaker: string,
      startedAt?: number,
      partial?: boolean,
      language?: string
    ): Promise<
      string | { text: string; name?: string; echo?: boolean; cluster?: string; separation?: 'warming' | 'unavailable' }
    > {
      return transport.invoke(IPC.cohereSherpaFeed, {
        samples,
        speaker,
        startedAt,
        ...(partial ? { partial: true } : {}),
        ...(language ? { language } : {})
      }) as Promise<
        | string
        | { text: string; name?: string; echo?: boolean; cluster?: string; separation?: 'warming' | 'unavailable' }
      >
    },
    tinyAsrFeed(
      samples: Float32Array,
      speaker: string,
      startedAt?: number,
      partial?: boolean,
      language?: string
    ): Promise<
      string | { text: string; name?: string; echo?: boolean; cluster?: string; separation?: 'warming' | 'unavailable' }
    > {
      return transport.invoke(IPC.tinyAsrFeed, {
        samples,
        speaker,
        startedAt,
        ...(partial ? { partial: true } : {}),
        ...(language ? { language } : {})
      }) as Promise<
        | string
        | { text: string; name?: string; echo?: boolean; cluster?: string; separation?: 'warming' | 'unavailable' }
      >
    }
  }
}
