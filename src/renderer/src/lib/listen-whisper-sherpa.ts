/**
 * Live Listen bridge for hardware-aware sherpa-onnx Whisper (main-process utilityProcess).
 * Keeps listen-worker-host.ts and listen-decode-pump.ts compact and preserves legacy WebWorker tests.
 */
import { LANGUAGE_NAMES } from '@shared/lang-id'
import { METIS_PACKAGE_PROFILE } from '@shared/package-profile'
import type { WhisperDeviceTierState } from '@shared/whisper-device-tier'
import { recognizerStatusFor, type RecognizerStatus } from './listen-recognizer-status'
import { rememberFeedVoice } from './speaker-voice-memory'

// Above main's own 120 s request limit: the first window waits for the model to load, and giving up here does not stop
// main's decode, it only throws its text away.
const WHISPER_SHERPA_FEED_TIMEOUT_MS = 125_000
const TIER_POLL_MS = 500
const PERSISTENT_FAILURE_THRESHOLD = 3

let lastFailureEpoch = -1
let consecutiveFailures = 0

export function resetWhisperSherpaFailureCount(): void {
  lastFailureEpoch = -1
  consecutiveFailures = 0
}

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
    automatic?: boolean
  }) => Promise<{ ok: boolean; state?: WhisperDeviceTierState; error?: string }>
  asrBundled?: () => Promise<boolean>
}

// Set for a whole capture session that runs on the Whisper shipped in the installer. Both checks below answer false
// for it, so every window goes to the web worker and the session never changes model half way.
let bundledSession = false

export function releaseBundledWhisper(): void {
  bundledSession = false
}

/**
 * True when this session should start on the installer's own Whisper instead of waiting for the download. Only for a
 * language the person chose: left to detect, that model writes English whatever is said.
 */
export async function claimBundledWhisper(language: string): Promise<boolean> {
  bundledSession = false
  const toto = getWhisperBridge()
  // A lean package ships neither the model nor the worker that runs it.
  if (METIS_PACKAGE_PROFILE === 'lean' || !(LANGUAGE_NAMES as readonly string[]).includes(language)) return false
  if (!toto?.whisperTierState || !toto.asrBundled) return false
  const tier = await toto.whisperTierState().catch(() => null)
  if (!tier || tier.ready || !(await toto.asrBundled().catch(() => false))) return false
  // The better model keeps downloading and is used from the next meeting.
  void toto.whisperTierInstall?.({ automatic: true }).catch(() => undefined)
  bundledSession = true
  return true
}

function getWhisperBridge(): WhisperSherpaTotoBridge | undefined {
  return (globalThis as unknown as { window?: { toto?: WhisperSherpaTotoBridge } }).window?.toto
}

export function hasWhisperSherpaFeed(): boolean {
  return !bundledSession && typeof getWhisperBridge()?.whisperSherpaFeed === 'function'
}

export function hasWhisperSherpaBoot(): boolean {
  const toto = getWhisperBridge()
  return (
    !bundledSession &&
    typeof toto?.whisperSherpaFeed === 'function' &&
    typeof toto?.whisperTierState === 'function' &&
    typeof toto?.whisperTierInstall === 'function'
  )
}

/** An empty preview window asks main to load the model and decodes nothing. */
async function warmWhisperSherpa(language: string, isOpen: () => boolean): Promise<void> {
  const load = getWhisperBridge()?.whisperSherpaFeed?.(new Float32Array(0), 'you', undefined, true, language)
  let poll: ReturnType<typeof setInterval> | undefined
  const closed = new Promise<void>((resolve) => {
    poll = setInterval(() => !isOpen() && resolve(), TIER_POLL_MS)
  })
  await Promise.race([Promise.resolve(load).catch(() => undefined), closed])
  clearInterval(poll)
}

export async function bootWhisperSherpaSession(opts: {
  language: string
  isOpen: () => boolean
  setReadyNow: (ready: boolean) => void
  onLoading: (pct: number | null) => void
  onReady: (status: RecognizerStatus) => void
  onFail: (message: string) => void
  onAbort?: () => void
  pump: () => void
}): Promise<void> {
  resetWhisperSherpaFailureCount()
  opts.setReadyNow(false)
  opts.onLoading(null)
  let settled = false
  const settleAborted = (): void => {
    if (settled) return
    settled = true
    opts.setReadyNow(false)
    if (opts.onAbort) opts.onAbort()
    else opts.onFail('Whisper model download cancelled.')
  }
  const toto = getWhisperBridge()
  if (!toto?.whisperTierState || !toto?.whisperTierInstall) {
    settled = true
    opts.onFail('Offline Whisper is not available for this install.')
    return
  }
  const whisperTierState = toto.whisperTierState
  const whisperTierInstall = toto.whisperTierInstall
  let tier: WhisperDeviceTierState
  try {
    tier = await whisperTierState()
  } catch (error) {
    if (!opts.isOpen()) {
      settleAborted()
      return
    }
    settled = true
    opts.onFail(error instanceof Error && error.message ? error.message : 'Whisper model status failed.')
    return
  }
  if (!opts.isOpen()) {
    settleAborted()
    return
  }

  if (!tier.ready) {
    if (!tier.available) {
      settled = true
      opts.onFail(tier.error ?? 'Offline Whisper is not available for this install.')
      return
    }
    opts.onLoading(Math.round(tier.progress * 100))
    let poll: ReturnType<typeof setInterval> | undefined
    const closed = new Promise<'aborted'>((resolve) => {
      poll = setInterval(() => {
        if (!opts.isOpen()) {
          if (poll) clearInterval(poll)
          resolve('aborted')
          return
        }
        void whisperTierState()
          .then((next: WhisperDeviceTierState) => {
            if (!opts.isOpen()) {
              if (poll) clearInterval(poll)
              resolve('aborted')
              return
            }
            if (next.status === 'downloading') opts.onLoading(Math.round(next.progress * 100))
          })
          .catch(() => undefined)
      }, TIER_POLL_MS)
    })

    // A start is not the person asking for a larger model, or taking back a removal: main fetches Base.
    const installPromise = whisperTierInstall({ automatic: true })
    // Prevent an unhandled rejection if Stop Meeting aborts the race before install settles.
    void installPromise.catch(() => undefined)

    try {
      const raceResult = await Promise.race([installPromise, closed])
      if (poll) clearInterval(poll)
      if (raceResult === 'aborted' || !opts.isOpen()) {
        settleAborted()
        return
      }
      if (!raceResult.ok && !raceResult.state?.ready) {
        settled = true
        opts.onFail(raceResult.error ?? raceResult.state?.error ?? 'Could not download the Whisper model.')
        return
      }
      tier = raceResult.state ?? (await whisperTierState())
    } catch (error) {
      if (poll) clearInterval(poll)
      if (!opts.isOpen()) {
        settleAborted()
        return
      }
      settled = true
      opts.onFail(error instanceof Error && error.message ? error.message : 'Could not download the Whisper model.')
      return
    }
  }

  if (!opts.isOpen()) {
    settleAborted()
    return
  }
  if (!tier.ready) {
    settled = true
    opts.onFail(tier.error ?? 'Whisper model is not ready.')
    return
  }
  // Load it into memory now: a weak PC can take over a minute. The status stays "loading" meanwhile and the words
  // spoken are queued. A meeting that ends first lets go; a load that fails is retried by the first window.
  opts.onLoading(null)
  await warmWhisperSherpa(opts.language, opts.isOpen)
  if (!opts.isOpen()) return
  settled = true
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
  settleWarming?: (committedAt: number | null, speakerName: string | undefined, echoed: boolean, res: unknown) => void
  onTranscript?: (text: string, partial: boolean) => void
  onSuccess?: () => void
  onFailure?: (error: unknown, consecutiveFailures: number) => void
  onPersistentError?: (message: string, consecutiveFailures: number) => void
  setBusy: (busy: boolean) => void
  pump: () => void
}): void {
  const toto = getWhisperBridge()
  if (!toto?.whisperSherpaFeed) {
    opts.clearProvisional()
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
      if (lastFailureEpoch === opts.jobEpoch) consecutiveFailures = 0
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
      const detail = err instanceof Error && err.message ? err.message : 'Whisper transcription failed.'
      console.warn('[listen] whisper sherpa window failed:', detail)
      if (lastFailureEpoch !== opts.jobEpoch) {
        lastFailureEpoch = opts.jobEpoch
        consecutiveFailures = 0
      }
      consecutiveFailures += 1
      opts.onFailure?.(err, consecutiveFailures)
      if (consecutiveFailures >= PERSISTENT_FAILURE_THRESHOLD) {
        opts.onPersistentError?.(
          'Offline Whisper is having trouble transcribing. Audio decode failed repeatedly.',
          consecutiveFailures
        )
      }
    })
    .finally(() => {
      if (timer) clearTimeout(timer)
      if (opts.currentEpoch() !== opts.jobEpoch) return
      opts.clearProvisional()
      opts.setBusy(false)
      opts.pump()
    })
}
