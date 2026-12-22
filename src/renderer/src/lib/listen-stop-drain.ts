import type { ListenAudioChannel } from './listen-audio-channels'

export type StopDrainOutcome = 'drained' | 'aborted' | 'revoked'
export type StopDrainCallback = (outcome: StopDrainOutcome) => void

export function settleStopCallbacks(operation: { callbacks: StopDrainCallback[] }, outcome: StopDrainOutcome): void {
  const callbacks = operation.callbacks.splice(0)
  for (const callback of callbacks) {
    try {
      callback(outcome)
    } catch (error) {
      console.warn('[listen] stop drain callback failed:', error)
    }
  }
}

export const STOP_FLUSH_INCOMPLETE_MSG =
  'Could not confirm the final audio flush. The transcript may be missing the last words.'
export const STOP_DRAIN_INCOMPLETE_MSG =
  'Transcription did not finish before Stop completed. The transcript may be incomplete.'
export const CLOUD_STT_FINALIZE_INCOMPLETE_MSG =
  'Cloud speech did not confirm its final words before Stop completed. The transcript may be incomplete.'

// Stop-only bounds on time without progress, not on total time. Each is above the engine's worst single window
// (timeout times attempts), so a slow decoder that is still working never loses its backlog.
const WHISPER_STOP_DRAIN_NO_PROGRESS_MS = 180_000
const NATIVE_STOP_DRAIN_NO_PROGRESS_MS: Record<string, number> = {
  parakeet: 2 * 5_000 + 1_000,
  apple: 5_000 + 1_000,
  cohere: 15_000 + 1_000
}

export function stopDrainNoProgressMs(engine: string): number {
  return NATIVE_STOP_DRAIN_NO_PROGRESS_MS[engine] ?? WHISPER_STOP_DRAIN_NO_PROGRESS_MS
}

/** How much captured speech never became text, or null when it is too little to matter. */
export function missingSpeechMessage(samples: number): string | null {
  if (samples < 8_000) return null
  const seconds = Math.max(1, Math.round(samples / 16_000))
  return `About ${seconds} second${seconds === 1 ? '' : 's'} of speech could not be transcribed.`
}

export const FINISHING_MSG =
  'Finishing the transcript. This can take a minute, and your meeting will be saved when it is done.'
export const MODEL_FAILED_STOP_MSG =
  'The speech model could not load. Check your internet connection and free disk space, then start Listen again.'

/** The banner after Stop: what was already shown, plus a line for each part of the stop that did not finish. */
export function stopBannerError(
  shown: string | null,
  operation: { flushIncomplete: boolean; drainIncomplete: boolean; missingSamples?: number; modelFailed?: boolean },
  finalizeIncomplete: boolean
): string | null {
  const warnings = [
    operation.flushIncomplete ? STOP_FLUSH_INCOMPLETE_MSG : null,
    operation.drainIncomplete ? STOP_DRAIN_INCOMPLETE_MSG : null,
    finalizeIncomplete ? CLOUD_STT_FINALIZE_INCOMPLETE_MSG : null,
    operation.modelFailed ? MODEL_FAILED_STOP_MSG : null,
    missingSpeechMessage(operation.missingSamples ?? 0)
  ].filter((warning): warning is string => warning !== null)
  let error = shown
  for (const warning of warnings) {
    if (!error) error = warning
    else if (!error.includes(warning)) error = `${error} ${warning}`
  }
  return error
}

export interface StopDrainOperation {
  epoch: number
  requestId: string
  phase: 'sealing' | 'draining' | 'finalizing' | 'finished'
  pendingAcks: Map<'them' | 'you', ListenAudioChannel>
  callbacks: StopDrainCallback[]
  ackTimer: ReturnType<typeof setTimeout> | null
  flushIncomplete: boolean
  drainIncomplete: boolean
  missingSamples?: number
  modelFailed?: boolean
  beginDrain: () => void
}
