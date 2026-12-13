/**
 * Live Listen bridge for hardware-aware sherpa-onnx Whisper (main-process utilityProcess).
 * Keeps listen-worker-host.ts and listen-decode-pump.ts compact and preserves legacy WebWorker tests.
 */
import type { WhisperDeviceTierState } from '@shared/whisper-device-tier'
import { recognizerStatusFor, type RecognizerStatus } from './listen-recognizer-status'
import { rememberFeedVoice } from './speaker-voice-memory'

const WHISPER_SHERPA_FEED_TIMEOUT_MS = 15_000
const TIER_POLL_MS = 500

type Speaker = 'them' | 'you'

interface WhisperSherpaFeedResult {
  text: string
  name?: string
  speakerCluster?: string
  echo?: boolean
}

interface WhisperSherpaTotoBridge {
  whisperSherpaFeed?: (
    audio: Float32Array,
    speaker: Speaker,
    startedAt?: number,
    partial?: boolean,
    language?: string
  ) => Promise<string | WhisperSherpaFeedResult>
  whisperTierState?: () => Promise<WhisperDeviceTierState>
  whisperTierInstall?: (options?: {
    target?: 'whisper' | 'voxtral' | 'cohere'
  }) => Promise<{ ok: boolean; state?: WhisperDeviceTierState; error?: string }>
}

function getWhisperBridge(): WhisperSherpaTotoBridge | undefined {
  return (globalThis as unknown as { window?: { toto?: WhisperSherpaTotoBridge } }).window?.toto
}

export function hasWhisperSherpaFeed(): boolean {
  return typeof getWhisperBridge()?.whisperSherpaFeed === 'function'
}

export function hasWhisperSherpaBoot(): boolean {
  const toto = getWhisperBridge()
  return (
    typeof toto?.whisperSherpaFeed === 'function' &&
    typeof toto?.whisperTierState === 'function' &&
    typeof toto?.whisperTierInstall === 'function'
  )
}

export async function bootWhisperSherpaSession(opts: {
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
  const toto = getWhisperBridge()
  if (!toto?.whisperTierState || !toto?.whisperTierInstall) {
    opts.onFail('Offline Whisper is not available for this install.')
    return
  }
  const whisperTierState = toto.whisperTierState
  const whisperTierInstall = toto.whisperTierInstall
  let tier: WhisperDeviceTierState
  try {
    tier = await whisperTierState()
  } catch (error) {
    if (!opts.isOpen()) return
    opts.onFail(error instanceof Error && error.message ? error.message : 'Whisper model status failed.')
    return
  }
  if (!opts.isOpen()) return

  const useCohere = tier.cohere?.selected === true
  const modelReady = useCohere ? tier.cohere?.ready === true : tier.ready
  const modelAvailable = useCohere ? tier.cohere?.available === true : tier.available
  const modelProgress = useCohere ? (tier.cohere?.progress ?? 0) : tier.progress
  const modelError = useCohere ? tier.cohere?.error : tier.error
  const modelName = useCohere ? 'Cohere Transcribe 2 Nano' : 'the Whisper model'

  if (!modelReady) {
    if (!modelAvailable) {
      opts.onFail(modelError ?? `Offline ${modelName} is not available for this install.`)
      return
    }
    opts.onLoading(Math.round(modelProgress * 100))
    const poll = setInterval(() => {
      if (!opts.isOpen()) {
        clearInterval(poll)
        return
      }
      void whisperTierState()
        .then((next: WhisperDeviceTierState) => {
          if (!opts.isOpen()) return
          if (useCohere) {
            if (next.cohere?.status === 'downloading') opts.onLoading(Math.round(next.cohere.progress * 100))
          } else if (next.status === 'downloading') {
            opts.onLoading(Math.round(next.progress * 100))
          }
        })
        .catch(() => undefined)
    }, TIER_POLL_MS)

    try {
      const res = useCohere ? await whisperTierInstall({ target: 'cohere' }) : await whisperTierInstall()
      clearInterval(poll)
      if (!opts.isOpen()) return
      const resReady = useCohere ? res.state?.cohere?.ready === true : res.state?.ready === true
      if (!res.ok && !resReady) {
        opts.onFail(
          res.error ?? (useCohere ? res.state?.cohere?.error : res.state?.error) ?? `Could not download ${modelName}.`
        )
        return
      }
      tier = res.state ?? (await whisperTierState())
    } catch (error) {
      clearInterval(poll)
      if (!opts.isOpen()) return
      opts.onFail(error instanceof Error && error.message ? error.message : `Could not download ${modelName}.`)
      return
    }
  }

  if (!opts.isOpen()) return
  const finalReady = useCohere ? tier.cohere?.ready === true : tier.ready
  if (!finalReady) {
    opts.onFail((useCohere ? tier.cohere?.error : tier.error) ?? `${modelName} is not ready.`)
    return
  }
  opts.setReadyNow(true)
  const modelHint = useCohere || tier.activeTierId === 'whisper-turbo' ? 'webgpu' : 'wasm'
  opts.onReady(recognizerStatusFor('whisper', modelHint, opts.language, null))
  opts.pump()
}

export function dispatchWhisperSherpaWindow(opts: {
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
  setBusy: (busy: boolean) => void
  pump: () => void
}): void {
  const toto = getWhisperBridge()
  if (!toto?.whisperSherpaFeed) {
    opts.setBusy(false)
    return
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const feed = toto.whisperSherpaFeed(opts.audio, opts.speaker, opts.startedAt, opts.partial, opts.language)
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('whisper sherpa feed timed out')), WHISPER_SHERPA_FEED_TIMEOUT_MS)
  })
  void Promise.race([feed, timeout])
    .then((res) => {
      if (opts.currentEpoch() !== opts.jobEpoch) return
      opts.clearProvisional()
      const text = typeof res === 'string' ? res : res.text
      const speakerName = typeof res === 'string' ? undefined : res.name
      if (typeof res !== 'string') rememberFeedVoice(res)
      const echoed = typeof res !== 'string' && res.echo === true
      if (echoed) opts.dropProvisionalSpeaker(opts.speaker)
      if (text !== '') opts.commitLine(text, opts.speaker, speakerName, !!opts.partial)
    })
    .catch((err) => {
      if (opts.currentEpoch() !== opts.jobEpoch) return
      console.warn('[listen] whisper sherpa window failed:', (err as Error)?.message)
    })
    .finally(() => {
      if (timer) clearTimeout(timer)
      if (opts.currentEpoch() !== opts.jobEpoch) return
      opts.clearProvisional()
      opts.setBusy(false)
      opts.pump()
    })
}
