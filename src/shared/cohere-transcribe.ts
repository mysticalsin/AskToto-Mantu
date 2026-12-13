/**
 * Cohere Transcribe 2.0 Nano (sherpa-onnx int8) model manifest, language mapper, and settings schema.
 * Apache-2.0, 518 MB total, 14 languages, runs natively on Métis's existing sherpa-onnx utility process.
 * Every model file is pinned to an exact 40-char HuggingFace commit SHA, byte length, and SHA-256 digest.
 */
import { z } from 'zod'
import { marketedRamGB } from './device-budget'

export const COHERE_TRANSCRIBE_MODEL_ID = 'cohere-transcribe-2-nano' as const

export type AsrLocalModelId = 'default' | typeof COHERE_TRANSCRIBE_MODEL_ID

export const COHERE_TRANSCRIBE_SETTINGS_SHAPE = {
  asrLocalModel: z.enum(['default', COHERE_TRANSCRIBE_MODEL_ID]).default('default')
}

export const DEFAULT_COHERE_TRANSCRIBE_SETTINGS: { asrLocalModel: AsrLocalModelId } = {
  asrLocalModel: 'default'
}

export interface CohereTranscribeFile {
  readonly filename: string
  readonly bytes: number
  readonly sha256: string
}

export interface CohereTranscribeSpec {
  readonly id: typeof COHERE_TRANSCRIBE_MODEL_ID
  readonly label: string
  readonly repo: string
  readonly revision: string
  readonly license: 'Apache-2.0'
  readonly encoderFile: string
  readonly decoderFile: string
  readonly tokensFile: string
  readonly supportedLanguages: readonly string[]
  readonly files: readonly CohereTranscribeFile[]
  readonly totalBytes: number
}

export type CohereTranscribeModelStatus = 'idle' | 'downloading' | 'ready' | 'error' | 'unavailable'

export interface CohereTranscribeDeviceState {
  status: CohereTranscribeModelStatus
  ready: boolean
  available: boolean
  selected: boolean
  label: string
  bytesTotal: number
  bytesDone: number
  progress: number
  ramGB: number
  cpuCores: number
  userRemoved: boolean
  error?: string
}

export const COHERE_TRANSCRIBE_MIN_RAM_GB = 8
export const COHERE_TRANSCRIBE_MIN_AVAIL_BYTES = Math.round(1.5 * 1024 ** 3)
export const COHERE_TRANSCRIBE_MIN_DISK_BYTES = 1 * 1024 ** 3

export const COHERE_SUPPORTED_LANGUAGES = [
  'ar',
  'de',
  'el',
  'en',
  'es',
  'fr',
  'it',
  'ja',
  'ko',
  'nl',
  'pl',
  'pt',
  'vi',
  'zh'
] as const

const COHERE_LANG_SET: ReadonlySet<string> = new Set(COHERE_SUPPORTED_LANGUAGES)

const COHERE_NAME_TO_ISO: Readonly<Record<string, string>> = {
  arabic: 'ar',
  german: 'de',
  greek: 'el',
  english: 'en',
  spanish: 'es',
  french: 'fr',
  italian: 'it',
  japanese: 'ja',
  korean: 'ko',
  dutch: 'nl',
  polish: 'pl',
  portuguese: 'pt',
  vietnamese: 'vi',
  chinese: 'zh',
  cantonese: 'zh'
}

const COHERE_FILES: readonly CohereTranscribeFile[] = [
  {
    filename: 'encoder.onnx',
    bytes: 2_434_985,
    sha256: 'c4ef6ee9a3f15c99b3ee709de848e1336fc1cc4d64480ab2edae7abecf9bf76c'
  },
  {
    filename: 'encoder.onnx.data',
    bytes: 371_791_872,
    sha256: '3598ea22525ec29c7a4f59b13833fd98c68efb9df9cb84702de1c848307ddece'
  },
  {
    filename: 'decoder.onnx',
    bytes: 452_998,
    sha256: '0550d6079c2e8e8dcf459efc915d31592a711d627bf4e480d1ae7bb74d160a4f'
  },
  {
    filename: 'decoder.onnx.data',
    bytes: 143_052_800,
    sha256: 'edcf36a57a2e885e1c1b0af3748481a068bc768226ec23b06d9307e14482a866'
  },
  {
    filename: 'tokens.txt',
    bytes: 207_432,
    sha256: '21ab6cd6f8e45f78021764f2e904e66434ff3a82508463a7f0a218eada320899'
  }
]

export const COHERE_TRANSCRIBE_2_NANO_SPEC: CohereTranscribeSpec = {
  id: COHERE_TRANSCRIBE_MODEL_ID,
  label: 'Cohere Transcribe 2 Nano',
  repo: 'Sporer/sherpa-onnx-cohere-transcribe-2.0-nano-int8',
  revision: '9bff1a1247b6d156ed361deecbebbc644faeba79',
  license: 'Apache-2.0',
  encoderFile: 'encoder.onnx',
  decoderFile: 'decoder.onnx',
  tokensFile: 'tokens.txt',
  supportedLanguages: COHERE_SUPPORTED_LANGUAGES,
  files: COHERE_FILES,
  totalBytes: COHERE_FILES.reduce((sum, file) => sum + file.bytes, 0)
}

export function cohereTranscribeFileUrl(spec: CohereTranscribeSpec, file: CohereTranscribeFile): string {
  return `https://huggingface.co/${spec.repo}/resolve/${spec.revision}/${file.filename}`
}

/**
 * Map a Settings `asrLanguage` display name or BCP-47/ISO tag to one of Cohere Transcribe 2.0 Nano's
 * 14 supported ISO codes. Unlike Whisper, Cohere Transcribe requires an explicit language token, so
 * `'auto'`, empty, or unsupported values fall back cleanly to `'en'`.
 */
export function cohereIsoLanguageCode(setting: string | undefined | null): string {
  if (typeof setting !== 'string') return 'en'
  const trimmed = setting.trim().toLowerCase()
  if (!trimmed || trimmed === 'auto') return 'en'
  const byName = COHERE_NAME_TO_ISO[trimmed]
  if (byName) return byName
  if (COHERE_LANG_SET.has(trimmed)) return trimmed
  const primary = trimmed.split(/[-_]/)[0]
  if (primary && COHERE_LANG_SET.has(primary)) return primary
  return 'en'
}

export function evaluateCohereHardware(specs: { totalMemoryBytes: number; cpuCores: number }): {
  eligible: boolean
  ramGB: number
  cpuCores: number
  reason: string
} {
  const ramGB = marketedRamGB(specs.totalMemoryBytes)
  const cpuCores = Number.isFinite(specs.cpuCores) && specs.cpuCores > 0 ? Math.floor(specs.cpuCores) : 1
  if (ramGB < COHERE_TRANSCRIBE_MIN_RAM_GB) {
    return {
      eligible: false,
      ramGB,
      cpuCores,
      reason: `Requires >= ${COHERE_TRANSCRIBE_MIN_RAM_GB} GB RAM (${ramGB} GB detected).`
    }
  }
  return {
    eligible: true,
    ramGB,
    cpuCores,
    reason: 'Compact 518 MB int8 model ready for fast local transcription.'
  }
}
