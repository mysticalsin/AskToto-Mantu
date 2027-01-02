/**
 * Live Listen bridge for hardware-aware sherpa-onnx Cohere Transcribe 2 (main-process utilityProcess).
 * Keeps listen-worker-host.ts and listen-decode-pump.ts compact and mirrors listen-whisper-sherpa.ts.
 */
import { resolveFrenchLanguageHint } from '@shared/asr-decode-bias'
import type { WhisperDeviceTierState } from '@shared/whisper-device-tier'
import { effectiveSherpaLanguage } from './listen-language-probe'
import { recognizerStatusFor, type RecognizerStatus } from './listen-recognizer-status'
import { holdFeedsUntil } from './listen-parakeet-window'
import { rememberFeedVoice } from './speaker-voice-memory'

// Above main's own 120 s request limit: the first window waits for the model to load.
const COHERE_SHERPA_FEED_TIMEOUT_MS = 125_000
// The capture session whose model has already answered once, well or badly.
let answeredEpoch: number | null = null
const TIER_POLL_MS = 500

type Speaker = 'them' | 'you'

interface CohereSherpaFeedResult {
  text: string
  name?: string
  speakerCluster?: string
  echo?: boolean
}

interface CohereSherpaTotoBridge {
  cohereSherpaFeed?: (
    audio: Float32Array,
    speaker: Speaker,
    startedAt?: number,
    partial?: boolean,
    language?: string
  ) => Promise<string | CohereSherpaFeedResult>
  whisperTierState?: () => Promise<WhisperDeviceTierState>
  whisperTierInstall?: (options?: {
    target?: 'whisper' | 'voxtral' | 'cohere'
  }) => Promise<{ ok: boolean; state?: WhisperDeviceTierState; error?: string }>
}

function getCohereBridge(): CohereSherpaTotoBridge | undefined {
  return (globalThis as unknown as { window?: { toto?: CohereSherpaTotoBridge } }).window?.toto
}

export function hasCohereSherpaFeed(): boolean {
  return typeof getCohereBridge()?.cohereSherpaFeed === 'function'
}

export function hasCohereSherpaBoot(): boolean {
  const toto = getCohereBridge()
  return (
    typeof toto?.cohereSherpaFeed === 'function' &&
    typeof toto?.whisperTierState === 'function' &&
    typeof toto?.whisperTierInstall === 'function'
  )
}

/** An empty preview window asks main to load the model and decodes nothing. */
async function warmCohereSherpa(language: string, isOpen: () => boolean): Promise<void> {
  const load = getCohereBridge()?.cohereSherpaFeed?.(new Float32Array(0), 'you', undefined, true, language)
  let poll: ReturnType<typeof setInterval> | undefined
  const closed = new Promise<void>((resolve) => {
    poll = setInterval(() => !isOpen() && resolve(), TIER_POLL_MS)
  })
  await Promise.race([Promise.resolve(load).catch(() => undefined), closed])
  clearInterval(poll)
}

export async function bootCohereSherpaSession(opts: {
  language: string
  isOpen: () => boolean
  setReadyNow: (ready: boolean) => void
  onLoading: (pct: number | null) => void
  onReady: (status: RecognizerStatus) => void
  onFail: (message: string) => void
  pump: () => void
}): Promise<void> {
  opts.setReadyNow(false)
  opts.onLoading(null)
  const toto = getCohereBridge()
  if (!toto?.whisperTierState || !toto?.whisperTierInstall) {
    opts.onFail('Cohere Transcribe 2 is not available for this install.')
    return
  }
  const whisperTierState = toto.whisperTierState
  const whisperTierInstall = toto.whisperTierInstall

  let state: WhisperDeviceTierState
  try {
    state = await whisperTierState()
  } catch (error) {
    if (!opts.isOpen()) return
    opts.onFail(error instanceof Error && error.message ? error.message : 'Cohere Transcribe 2 status check failed.')
    return
  }
  if (!opts.isOpen()) return

  let cohere = state.cohere
  if (!cohere?.ready) {
    if (!cohere?.available) {
      opts.onFail(cohere?.reason ?? 'Cohere Transcribe 2 is not available on this device.')
      return
    }
    opts.onLoading(Math.round(cohere.progress * 100))
    const poll = setInterval(() => {
      if (!opts.isOpen()) {
        clearInterval(poll)
        return
      }
      void whisperTierState()
        .then((next) => {
          if (!opts.isOpen()) return
          if (next.cohere?.status === 'downloading') opts.onLoading(Math.round(next.cohere.progress * 100))
        })
        .catch(() => undefined)
    }, TIER_POLL_MS)

    try {
      const res = await whisperTierInstall({ target: 'cohere' })
      clearInterval(poll)
      if (!opts.isOpen()) return
      if (!res.ok && !res.state?.cohere?.ready) {
        opts.onFail(res.error ?? res.state?.cohere?.error ?? 'Could not download Cohere Transcribe 2.')
        return
      }
      cohere = res.state?.cohere ?? (await whisperTierState()).cohere
    } catch (error) {
      clearInterval(poll)
      if (!opts.isOpen()) return
      opts.onFail(error instanceof Error && error.message ? error.message : 'Could not download Cohere Transcribe 2.')
      return
    }
  }

  if (!opts.isOpen()) return
  if (!cohere?.ready) {
    opts.onFail(cohere?.error ?? 'Cohere Transcribe 2 is not ready.')
    return
  }
  // Load it into memory now, as for Whisper: the status stays "loading" and the words spoken are queued.
  opts.onLoading(null)
  await warmCohereSherpa(opts.language, opts.isOpen)
  if (!opts.isOpen()) return
  opts.setReadyNow(true)
  opts.onReady(recognizerStatusFor('cohere', null, opts.language, null))
  opts.pump()
}

/** The language a Cohere window is asked in: the chosen one, else the session's pin, else a French hint. */
export function cohereWindowLanguage(asrLanguage: string | undefined, pinnedLang: string | null | undefined): string {
  const osLocale = typeof navigator === 'undefined' ? '' : navigator.language
  const fallback =
    asrLanguage === 'auto' && !pinnedLang
      ? (resolveFrenchLanguageHint({ session: asrLanguage, osLocale }) ?? 'auto')
      : null
  return effectiveSherpaLanguage(asrLanguage, pinnedLang ?? fallback)
}

export type SherpaFileFeed = NonNullable<CohereSherpaTotoBridge['cohereSherpaFeed']>

export interface SherpaFileWindow {
  audio: Float32Array
  speaker: Speaker
  startedAt?: number
  partial?: boolean
  language: string
  jobEpoch: number
  currentEpoch: () => number
  clearProvisional: () => void
  dropProvisionalSpeaker: (speaker: Speaker) => void
  commitLine: (text: string, speaker: Speaker, name?: string, partial?: boolean) => number | null
  settleWarming?: (committedAt: number | null, speakerName: string | undefined, echoed: boolean, res: unknown) => void
  onTranscript?: (text: string, partial: boolean) => void
  onSuccess?: () => void
  onFailure?: (error: unknown) => void
  setBusy: (busy: boolean) => void
  pump: () => void
}

export function dispatchCohereSherpaWindow(opts: SherpaFileWindow): void {
  dispatchSherpaFileWindow(opts, getCohereBridge()?.cohereSherpaFeed, 'cohere sherpa')
}

/** One finished window to a model that is called once per window; TinyASR takes the same path. */
export function dispatchSherpaFileWindow(opts: SherpaFileWindow, send: SherpaFileFeed | undefined, name: string): void {
  if (!send) {
    opts.clearProvisional()
    opts.setBusy(false)
    return
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const feed = send(opts.audio, opts.speaker, opts.startedAt, opts.partial, opts.language)
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${name} feed timed out`)), COHERE_SHERPA_FEED_TIMEOUT_MS)
  })
  const decode = Promise.race([feed, timeout])
  // Stop's idle limit is shorter than a model load: until the model answers, a decode in flight counts as progress.
  // Not after that, or a stuck engine would keep Stop waiting for every queued window.
  if (answeredEpoch !== opts.jobEpoch) holdFeedsUntil(decode)
  void decode
    .then((res) => {
      if (opts.currentEpoch() !== opts.jobEpoch) return
      opts.clearProvisional()
      opts.onSuccess?.()
      const text = typeof res === 'string' ? res : res.text
      const speakerName = typeof res === 'string' ? undefined : res.name
      if (typeof res !== 'string') rememberFeedVoice(res)
      const echoed = typeof res !== 'string' && res.echo === true
      if (echoed) opts.dropProvisionalSpeaker(opts.speaker)
      const committedAt = text !== '' ? opts.commitLine(text, opts.speaker, speakerName, !!opts.partial) : null
      if (text !== '' && !echoed) opts.onTranscript?.(text, !!opts.partial)
      opts.settleWarming?.(committedAt, speakerName, echoed, res)
    })
    .catch((err) => {
      if (opts.currentEpoch() !== opts.jobEpoch) return
      console.warn(`[listen] ${name} window failed:`, (err as Error)?.message)
      opts.onFailure?.(err)
    })
    .finally(() => {
      if (timer) clearTimeout(timer)
      answeredEpoch = opts.jobEpoch
      if (opts.currentEpoch() !== opts.jobEpoch) return
      opts.clearProvisional()
      opts.setBusy(false)
      opts.pump()
    })
}
