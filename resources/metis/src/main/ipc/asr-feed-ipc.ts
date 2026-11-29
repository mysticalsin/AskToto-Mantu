/**
 * Live ASR feed handlers. Decode and speaker embedding start together, so a window costs
 * the slower of the two. Partial windows skip the embedding. Operator observation never
 * delays the reply. Echo defense is unchanged: a THEM window labeled echo returns no text.
 */
import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { resolveFrenchLanguageHint } from '@shared/asr-decode-bias'
import { IPC } from '@shared/ipc'

interface FeedPayload {
  samples?: unknown
  speaker?: unknown
  startedAt?: unknown
  partial?: unknown
  language?: unknown
}

interface SpeakerLabel {
  name?: string
  echo?: boolean
}

export interface AsrFeedIpcDependencies {
  ipcMain: Pick<IpcMain, 'handle'>
  assertMainWindow(event: IpcMainInvokeEvent): void
  requireAuth(): boolean
  takeHotPath(bucket: 'asr-feed'): boolean
  parakeetTranscribe(samples: Float32Array, options?: { language?: 'fr' }): Promise<string>
  appleSpeechTranscribe(samples: Float32Array, locale?: string): Promise<string>
  appleSpeechLocale(language: string | undefined): string | undefined
  getSettings(): { asrLanguage?: string }
  captureLiveSpeakerKey(startedAt: unknown): string | null
  labelThemAudio(samples: Float32Array, key: string | null, owner: 'live'): Promise<SpeakerLabel | null>
  observeOperatorAudio(samples: Float32Array, key: string | null): Promise<void>
}

/** Register parakeet, Apple Speech, and the Whisper speaker-embed tap. */
export function registerAsrFeedIpc(deps: AsrFeedIpcDependencies): void {
  const {
    ipcMain,
    assertMainWindow,
    requireAuth,
    takeHotPath,
    parakeetTranscribe,
    appleSpeechTranscribe,
    appleSpeechLocale,
    getSettings,
    captureLiveSpeakerKey,
    labelThemAudio,
    observeOperatorAudio
  } = deps

  ipcMain.handle(IPC.parakeetFeed, async (e, payload: unknown) => {
    assertMainWindow(e)
    if (!requireAuth()) return ''
    if (!takeHotPath('asr-feed')) return ''
    const p = payload as FeedPayload
    if (!(p?.samples instanceof Float32Array)) return ''
    // 16kHz mono, 30s. Same cap as every other renderer-supplied PCM blob.
    if (p.samples.length > 16_000 * 30) return ''
    const speakerKey = captureLiveSpeakerKey(p.startedAt)
    const partial = p.partial === true
    const hint = resolveFrenchLanguageHint({
      session: getSettings().asrLanguage,
      detected: typeof p.language === 'string' ? p.language : undefined
    })
    const decode = parakeetTranscribe(p.samples, hint ? { language: hint } : undefined)
    const labelTask = (
      !partial && p.speaker === 'them' ? labelThemAudio(p.samples, speakerKey, 'live') : Promise.resolve(null)
    ).catch(() => null)
    if (!partial && p.speaker === 'you') {
      void Promise.resolve(observeOperatorAudio(p.samples, speakerKey)).catch(() => undefined)
    }
    const [text, label] = await Promise.all([decode, labelTask])
    if (label?.echo) return { text: '', echo: true }
    if (text && label) return { text, name: label.name }
    return { text }
  })

  ipcMain.handle(IPC.appleSpeechFeed, async (e, payload: unknown) => {
    assertMainWindow(e)
    if (!requireAuth()) return ''
    if (!takeHotPath('asr-feed')) return ''
    const p = payload as FeedPayload
    if (!(p?.samples instanceof Float32Array)) return ''
    if (p.samples.length > 16_000 * 30) return ''
    const speakerKey = captureLiveSpeakerKey(p.startedAt)
    const partial = p.partial === true
    const decode = appleSpeechTranscribe(p.samples, appleSpeechLocale(getSettings().asrLanguage))
    const labelTask = (
      !partial && p.speaker === 'them' ? labelThemAudio(p.samples, speakerKey, 'live') : Promise.resolve(null)
    ).catch(() => null)
    if (!partial && p.speaker === 'you') {
      void Promise.resolve(observeOperatorAudio(p.samples, speakerKey)).catch(() => undefined)
    }
    const [text, label] = await Promise.all([decode, labelTask])
    if (label?.echo) return { text: '', echo: true }
    if (text && label) return { text, name: label.name }
    return { text }
  })

  ipcMain.handle(IPC.speakerEmbed, async (e, payload: unknown) => {
    assertMainWindow(e)
    if (!requireAuth()) return {}
    const p = payload as FeedPayload
    if (!(p?.samples instanceof Float32Array)) return {}
    if (p.samples.length > 16_000 * 30) return {}
    if (p.partial === true) return {}
    const speakerKey = captureLiveSpeakerKey(p.startedAt)
    if (p.speaker === 'them') {
      const label = await labelThemAudio(p.samples, speakerKey, 'live').catch(() => null)
      if (label?.echo) return { echo: true as const }
      if (label) return { name: label.name }
    } else if (p.speaker === 'you') {
      void Promise.resolve(observeOperatorAudio(p.samples, speakerKey)).catch(() => undefined)
    }
    return {}
  })
}
