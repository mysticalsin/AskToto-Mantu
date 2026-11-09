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
