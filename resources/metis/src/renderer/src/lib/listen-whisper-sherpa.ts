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

export function hasWhisperSherpaFeed(): boolean {
  return typeof window !== 'undefined' && typeof window.toto?.whisperSherpaFeed === 'function'
}

export function hasWhisperSherpaBoot(): boolean {
  return (
    hasWhisperSherpaFeed() &&
    typeof window.toto?.whisperTierState === 'function' &&
    typeof window.toto?.whisperTierInstall === 'function'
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
  let tier: WhisperDeviceTierState
  try {
    tier = await window.toto.whisperTierState()
  } catch (error) {
    if (!opts.isOpen()) return
    opts.onFail(error instanceof Error && error.message ? error.message : 'Whisper model status failed.')
    return
  }
  if (!opts.isOpen()) return

  if (!tier.ready) {
    if (!tier.available) {
      opts.onFail(tier.error ?? 'Offline Whisper is not available for this install.')
      return
    }
    opts.onLoading(Math.round(tier.progress * 100))
    const poll = setInterval(() => {
      if (!opts.isOpen()) {
        clearInterval(poll)
        return
      }
      void window.toto
        .whisperTierState()
        .then((next) => {
          if (!opts.isOpen()) return
          if (next.status === 'downloading') opts.onLoading(Math.round(next.progress * 100))
        })
        .catch(() => undefined)
    }, TIER_POLL_MS)

    try {
      const res = await window.toto.whisperTierInstall()
      clearInterval(poll)
      if (!opts.isOpen()) return
      if (!res.ok && !res.state?.ready) {
        opts.onFail(res.error ?? res.state?.error ?? 'Could not download the Whisper model.')
        return
      }
      tier = res.state ?? (await window.toto.whisperTierState())
    } catch (error) {
      clearInterval(poll)
      if (!opts.isOpen()) return
      opts.onFail(error instanceof Error && error.message ? error.message : 'Could not download the Whisper model.')
      return
    }
  }

  if (!opts.isOpen()) return
  if (!tier.ready) {
    opts.onFail(tier.error ?? 'Whisper model is not ready.')
    return
  }
  opts.setReadyNow(true)
  const modelHint = tier.activeTierId === 'whisper-turbo' ? 'webgpu' : 'wasm'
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
  let timer: ReturnType<typeof setTimeout> | undefined
  const feed = window.toto.whisperSherpaFeed(opts.audio, opts.speaker, opts.startedAt, opts.partial, opts.language)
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
