export const SPEAKER_SAMPLE_RATE = 16_000
export const SPEAKER_MAX_SAMPLES = SPEAKER_SAMPLE_RATE * 30
export const SPEAKER_EMBEDDING_DIMENSIONS = 512
/** A local speaker needs at least this much clean audio (0.8 s) before it gets its own embedding. */
export const SPEAKER_MIN_TURN_SAMPLES = 12_800
/** At most three voices per window are kept; further local speakers are dropped after their overlap is cut. */
export const SPEAKER_MAX_LOCAL_SPEAKERS = 3

export type SpeakerEmbeddingOwner = 'live' | 'import'

/** One stretch of speech inside a window, in seconds from the window start. */
export interface SpeakerTurnWire {
  start: number
  end: number
  local: number
}

export type SpeakerEmbeddingHostRequest =
  | { type: 'warmup'; id: string; model: string }
  | { type: 'embed'; id: string; model: string; pcm: ArrayBuffer }
  | { type: 'diarize'; id: string; model: string; segmentation: string; pcm: ArrayBuffer }

/** The helper process timed out or died. Unlike a refusal or a busy queue, retrying the same work will not help. */
export class SpeakerHelperLostError extends Error {
  readonly code = 'SPEAKER_HELPER_LOST'
  constructor(message: string) {
    super(message)
    this.name = 'SpeakerHelperLostError'
  }
}

export interface SpeakerEmbeddingHostResponse {
  type?: 'result' | 'error'
  id?: string
  embedding?: ArrayBuffer
  message?: string
  turns?: SpeakerTurnWire[]
  speakers?: Array<{ local: number; speechMs: number; embedding: ArrayBuffer | null }>
}
