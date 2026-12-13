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

// Stop-only operational bound, aligned with main/whisper-import.ts's host request timeout. This is not a
// decode-performance promise or proof that a worker is hung; it only keeps shutdown finite when sealed
// outstanding work has made no progress for a prolonged period.
const WHISPER_STOP_DRAIN_NO_PROGRESS_MS = 180_000

export function stopDrainNoProgressMs(engine: string, nativeMs: number): number {
  return engine === 'parakeet' || engine === 'apple' || engine === 'cohere'
    ? nativeMs
    : WHISPER_STOP_DRAIN_NO_PROGRESS_MS
}

/** The banner after Stop: what was already shown, plus a line for each part of the stop that did not finish. */
export function stopBannerError(
  shown: string | null,
  operation: { flushIncomplete: boolean; drainIncomplete: boolean },
  finalizeIncomplete: boolean
): string | null {
  const warnings = [
    operation.flushIncomplete ? STOP_FLUSH_INCOMPLETE_MSG : null,
    operation.drainIncomplete ? STOP_DRAIN_INCOMPLETE_MSG : null,
    finalizeIncomplete ? CLOUD_STT_FINALIZE_INCOMPLETE_MSG : null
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
  beginDrain: () => void
}
