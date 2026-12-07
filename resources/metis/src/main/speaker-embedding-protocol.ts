import type { DiarizationSegment } from './speaker-diarization-offline'

export const SPEAKER_SAMPLE_RATE = 16_000
export const SPEAKER_MAX_SAMPLES = SPEAKER_SAMPLE_RATE * 30
/** Up to 30 minutes per offline diarization pass (bounded to prevent runaway memory). */
export const SPEAKER_DIARIZE_MAX_SAMPLES = SPEAKER_SAMPLE_RATE * 60 * 30
export const SPEAKER_EMBEDDING_DIMENSIONS = 512

export type SpeakerEmbeddingOwner = 'live' | 'import'

export type SpeakerEmbeddingHostRequest =
  | { type: 'warmup'; id: string; model: string }
  | { type: 'embed'; id: string; model: string; pcm: ArrayBuffer }
  | {
      type: 'diarize'
      id: string
      segmentationModel: string
      embeddingModel: string
      segmentationSha256?: string
      embeddingSha256?: string
      pcm: ArrayBuffer
      numClusters?: number
      threshold?: number
      /** Cap pure-speech sub-windows per diarization pass (32 on 2-core/4GB, 64 on 8GB, 96 on 16GB+). */
      maxSubWindows?: number
      /**
       * Skip PyAnnote (~970 MB C++ ONNX arena) on <= 4 GB RAM laptops and segment via zero-allocation
       * Energy-VAD + CAM++ embeddings only (~250 MB peak RSS, ~10x faster on 2-core CPUs).
       */
      lightweightVadOnly?: boolean
    }

export interface SpeakerDiarizedSegmentPayload extends DiarizationSegment {
  /** Fraction of this segment that is pure (non-overlapping) speech in [0, 1]. */
  nonOverlappedRatio: number
  /** Optional 512-dim CAM++ embedding computed strictly over pure non-overlapping frames of this segment. */
  embedding?: ArrayBuffer | null
}

export interface SpeakerEmbeddingHostResponse {
  type?: 'result' | 'error'
  id?: string
  embedding?: ArrayBuffer
  segments?: SpeakerDiarizedSegmentPayload[]
  message?: string
}
