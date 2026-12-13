import { cohereIsoLanguageCode } from '../shared/cohere-transcribe'
import { PARAKEET_V3_DEFAULTS } from '../shared/parakeet-v3-candidates'
import { whisperIsoLanguageCode } from '../shared/whisper-device-tier'

export interface ParakeetModelFiles {
  encoder: string
  decoder: string
  joiner: string
  tokens: string
}

export interface WhisperSherpaModelFiles {
  kind: 'whisper'
  encoder: string
  decoder: string
  tokens: string
  language?: string
}

export interface CohereSherpaModelFiles {
  kind: 'cohere'
  encoder: string
  decoder: string
  tokens: string
  language?: string
}

/**
 * Silence after every window. Removing it changes the French fixture (comma and capital versus a new sentence).
 * Head padding measured worse and stays off.
 */
export const PARAKEET_TAIL_PAD_SECONDS = 0.5

/** Recognizer options for the shipped int8 model. Hotwords stay off: beam search is required and was slower. */
export function parakeetRecognizerConfig(
  files: ParakeetModelFiles,
  numThreads: number
): {
  featConfig: { sampleRate: number; featureDim: number }
  modelConfig: {
    transducer: { encoder: string; decoder: string; joiner: string }
    tokens: string
    numThreads: number
    provider: 'cpu'
    modelType: 'nemo_transducer'
    debug: 0
  }
  decodingMethod: 'greedy_search'
} {
  return {
    featConfig: { sampleRate: 16_000, featureDim: 80 },
    modelConfig: {
      transducer: { encoder: files.encoder, decoder: files.decoder, joiner: files.joiner },
      tokens: files.tokens,
      numThreads,
      provider: PARAKEET_V3_DEFAULTS.provider,
      modelType: 'nemo_transducer',
      debug: 0
    },
    decodingMethod: PARAKEET_V3_DEFAULTS.decodingMethod
  }
}

/** Recognizer options for sherpa-onnx int8 Whisper models (99 languages, native auto-detect when language is ''). */
export function whisperSherpaRecognizerConfig(
  files: Pick<WhisperSherpaModelFiles, 'encoder' | 'decoder' | 'tokens'>,
  numThreads: number,
  language?: string
): {
  featConfig: { sampleRate: number; featureDim: number }
  modelConfig: {
    whisper: {
      encoder: string
      decoder: string
      language: string
      task: 'transcribe'
      tailPaddings: -1
    }
    tokens: string
    numThreads: number
    debug: 0
    provider: 'cpu'
  }
} {
  return {
    featConfig: { sampleRate: 16_000, featureDim: 80 },
    modelConfig: {
      whisper: {
        encoder: files.encoder,
        decoder: files.decoder,
        language: whisperIsoLanguageCode(language),
        task: 'transcribe',
        tailPaddings: -1
      },
      tokens: files.tokens,
      numThreads,
      debug: 0,
      provider: 'cpu'
    }
  }
}

/** Recognizer options for sherpa-onnx int8 Cohere Transcribe 2.0 Nano (14 languages, punctuation + ITN enabled). */
export function cohereTranscribeRecognizerConfig(
  files: Pick<CohereSherpaModelFiles, 'encoder' | 'decoder' | 'tokens'>,
  numThreads: number,
  language?: string
): {
  featConfig: { sampleRate: number; featureDim: number }
  modelConfig: {
    cohereTranscribe: {
      encoder: string
      decoder: string
      language: string
      usePunct: 1
      useItn: 1
    }
    tokens: string
    numThreads: number
    debug: 0
    provider: 'cpu'
  }
} {
  return {
    featConfig: { sampleRate: 16_000, featureDim: 80 },
    modelConfig: {
      cohereTranscribe: {
        encoder: files.encoder,
        decoder: files.decoder,
        language: cohereIsoLanguageCode(language),
        usePunct: 1,
        useItn: 1
      },
      tokens: files.tokens,
      numThreads,
      debug: 0,
      provider: 'cpu'
    }
  }
}
