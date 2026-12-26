/**
 * Hardware-aware 3-tier offline Whisper model manifest (sherpa-onnx int8) and pure selector.
 * Every model file is pinned to an exact 40-char HuggingFace commit SHA, byte length, and SHA-256 digest.
 */
import { marketedRamGB } from './device-budget'
import type { CohereDeviceState } from './cohere-device-tier'
import type { LanguageName } from './lang-id'
import type { VoxtralDeviceState } from './speech-hardware-tier'

export type WhisperDeviceTierId = 'whisper-base' | 'whisper-small' | 'whisper-turbo'
export type WhisperTierActionTarget = 'whisper' | 'voxtral' | 'cohere'

export interface WhisperTierFile {
  readonly filename: string
  readonly bytes: number
  readonly sha256: string
}

export interface WhisperDeviceTierSpec {
  readonly id: WhisperDeviceTierId
  readonly label: string
  readonly repo: string
  readonly revision: string
  readonly encoderFile: string
  readonly decoderFile: string
  readonly tokensFile: string
  readonly files: readonly WhisperTierFile[]
  readonly totalBytes: number
}

export interface DeviceHardwareSpecs {
  totalMemoryBytes: number
  availableMemoryBytes: number
  cpuCores: number
  arch: string
  platform: string
  freeDiskBytes?: number | null
}

export interface WhisperDeviceTierRecommendation {
  tierId: WhisperDeviceTierId
  spec: WhisperDeviceTierSpec
  ramGB: number
  availableGB: number
  cpuCores: number
  reason: string
}

export type WhisperDeviceModelStatus = 'idle' | 'downloading' | 'ready' | 'error' | 'unavailable'

export interface WhisperDeviceTierState {
  status: WhisperDeviceModelStatus
  ready: boolean
  available: boolean
  recommendedTierId: WhisperDeviceTierId
  installedTierId: WhisperDeviceTierId | null
  activeTierId: WhisperDeviceTierId | null
  label: string
  bytesTotal: number
  bytesDone: number
  progress: number
  ramGB: number
  cpuCores: number
  platform?: string
  arch?: string
  userRemoved: boolean
  error?: string
  /** Hardware-gated Mistral Voxtral Mini 3B Audio-LLM state (eligible on >= 16 GB RAM / >= 6 cores). */
  voxtral?: VoxtralDeviceState
  /** Hardware-gated Cohere Transcribe 2 (sherpa-onnx int8) state (eligible on >= 8 GB RAM / >= 4 cores). */
  cohere?: CohereDeviceState
}

const GIB = 1024 ** 3

export const WHISPER_TIER_TURBO_MIN_RAM_GB = 16
export const WHISPER_TIER_TURBO_MIN_CORES = 6
export const WHISPER_TIER_TURBO_MIN_AVAIL_BYTES = 4 * GIB
export const WHISPER_TIER_TURBO_MIN_DISK_BYTES = 2 * GIB
export const WHISPER_TIER_TURBO_RUNTIME_FLOOR_BYTES = 3 * GIB

export const WHISPER_TIER_SMALL_MIN_RAM_GB = 9
/** Small needs 2.7 times the processor time of Base, too much for a live meeting on 4 cores. */
export const WHISPER_TIER_SMALL_MIN_CORES = 5
export const WHISPER_TIER_SMALL_MIN_AVAIL_BYTES = Math.round(2.5 * GIB)
export const WHISPER_TIER_SMALL_MIN_DISK_BYTES = 1 * GIB

function buildTierSpec(spec: Omit<WhisperDeviceTierSpec, 'totalBytes'>): WhisperDeviceTierSpec {
  const totalBytes = spec.files.reduce((sum, file) => sum + file.bytes, 0)
  return { ...spec, totalBytes }
}

export const WHISPER_DEVICE_TIERS: Readonly<Record<WhisperDeviceTierId, WhisperDeviceTierSpec>> = {
  'whisper-base': buildTierSpec({
    id: 'whisper-base',
    label: 'Whisper Base',
    repo: 'csukuangfj/sherpa-onnx-whisper-base',
    revision: 'bb53ee204431c90d314c1cc08d28d23e5b7927cc',
    encoderFile: 'base-encoder.int8.onnx',
    decoderFile: 'base-decoder.int8.onnx',
    tokensFile: 'base-tokens.txt',
    files: [
      {
        filename: 'base-encoder.int8.onnx',
        bytes: 29_120_534,
        sha256: '0b8fb1304b6109976038efff5ace81720e00386f3ff6b54ee8c75291ca0a1e11'
      },
      {
        filename: 'base-decoder.int8.onnx',
        bytes: 130_672_026,
        sha256: '9759d217388a01b3a4c7c15533201067b48ae819c4daafc8624e64b9409dc02d'
      },
      {
        filename: 'base-tokens.txt',
        bytes: 816_730,
        sha256: 'b34b360dbb493e781e479794586d661700670d65564001f23024971d1f2fa126'
      }
    ]
  }),
  'whisper-small': buildTierSpec({
    id: 'whisper-small',
    label: 'Whisper Small',
    repo: 'csukuangfj/sherpa-onnx-whisper-small',
    revision: '8f3c18b358db4d1f2fc1eae49d75cd20989e4309',
    encoderFile: 'small-encoder.int8.onnx',
    decoderFile: 'small-decoder.int8.onnx',
    tokensFile: 'small-tokens.txt',
    files: [
      {
        filename: 'small-encoder.int8.onnx',
        bytes: 112_442_483,
        sha256: '4cbe7b22fa9026b843b60a68640c747de05bafb1a11b57edc0e66c232d9f33a9'
      },
      {
        filename: 'small-decoder.int8.onnx',
        bytes: 262_226_114,
        sha256: 'acad50b5c782696e91b55914cc5ab4f756f1532f76e22aa6fc615f39fb69a8ee'
      },
      {
        filename: 'small-tokens.txt',
        bytes: 816_730,
        sha256: 'b34b360dbb493e781e479794586d661700670d65564001f23024971d1f2fa126'
      }
    ]
  }),
  'whisper-turbo': buildTierSpec({
    id: 'whisper-turbo',
    label: 'Whisper Large v3 Turbo',
    repo: 'csukuangfj/sherpa-onnx-whisper-turbo',
    revision: '2ca6ff69fc878651b770880507669577ac41c2ff',
    encoderFile: 'turbo-encoder.int8.onnx',
    decoderFile: 'turbo-decoder.int8.onnx',
    tokensFile: 'turbo-tokens.txt',
    files: [
      {
        filename: 'turbo-encoder.int8.onnx',
        bytes: 674_716_297,
        sha256: 'b02dcdf54f348741e93fe732b67d933c8dcb6735655f710640143081db38878b'
      },
      {
        filename: 'turbo-decoder.int8.onnx',
        bytes: 361_080_764,
        sha256: '20accd02388482eb3a46bd615631adfdc85e1eb2c7db9ea3f02a40ffe6b81547'
      },
      {
        filename: 'turbo-tokens.txt',
        bytes: 816_730,
        sha256: 'b34b360dbb493e781e479794586d661700670d65564001f23024971d1f2fa126'
      }
    ]
  })
}

/** Descending quality order for runtime selection across installed tiers. */
export const WHISPER_TIER_PRIORITY: readonly WhisperDeviceTierId[] = ['whisper-turbo', 'whisper-small', 'whisper-base']

export function whisperTierFileUrl(spec: WhisperDeviceTierSpec, file: WhisperTierFile): string {
  return `https://huggingface.co/${spec.repo}/resolve/${spec.revision}/${file.filename}`
}

export function formatWhisperTierSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB'
  if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(2)} GB`
  return `${Math.round(bytes / 1_000_000)} MB`
}

/**
 * Pure device-spec tier selector.
 * - >= 16 GB RAM, >= 6 cores, >= 4 GB available RAM, >= 2.0 GB free disk (when known) -> whisper-turbo
 * - > 8 GB RAM, >= 2.5 GB available RAM, >= 1.0 GB free disk (when known) -> whisper-small
 * - Otherwise -> whisper-base
 */
export function recommendWhisperDeviceTier(specs: DeviceHardwareSpecs): WhisperDeviceTierRecommendation {
  const ramGB = marketedRamGB(specs.totalMemoryBytes)
  const availableBytes =
    Number.isFinite(specs.availableMemoryBytes) && specs.availableMemoryBytes > 0 ? specs.availableMemoryBytes : 0
  const availableGB = Math.round((availableBytes / GIB) * 10) / 10
  const cpuCores = Number.isFinite(specs.cpuCores) && specs.cpuCores > 0 ? Math.floor(specs.cpuCores) : 1
  const freeDisk =
    specs.freeDiskBytes !== undefined && specs.freeDiskBytes !== null && Number.isFinite(specs.freeDiskBytes)
      ? Math.max(0, specs.freeDiskBytes)
      : null

  if (
    ramGB >= WHISPER_TIER_TURBO_MIN_RAM_GB &&
    cpuCores >= WHISPER_TIER_TURBO_MIN_CORES &&
    availableBytes >= WHISPER_TIER_TURBO_MIN_AVAIL_BYTES &&
    (freeDisk === null || freeDisk >= WHISPER_TIER_TURBO_MIN_DISK_BYTES)
  ) {
    return {
      tierId: 'whisper-turbo',
      spec: WHISPER_DEVICE_TIERS['whisper-turbo'],
      ramGB,
      availableGB,
      cpuCores,
      reason: 'High-memory multi-core device'
    }
  }

  if (
    ramGB >= WHISPER_TIER_SMALL_MIN_RAM_GB &&
    cpuCores >= WHISPER_TIER_SMALL_MIN_CORES &&
    availableBytes >= WHISPER_TIER_SMALL_MIN_AVAIL_BYTES &&
    (freeDisk === null || freeDisk >= WHISPER_TIER_SMALL_MIN_DISK_BYTES)
  ) {
    return {
      tierId: 'whisper-small',
      spec: WHISPER_DEVICE_TIERS['whisper-small'],
      ramGB,
      availableGB,
      cpuCores,
      reason: 'Balanced memory profile'
    }
  }

  return {
    tierId: 'whisper-base',
    spec: WHISPER_DEVICE_TIERS['whisper-base'],
    ramGB,
    availableGB,
    cpuCores,
    reason: 'Compact memory or storage headroom'
  }
}

/** Complete mapping from Settings LANGUAGE_NAMES (src/shared/lang-id.ts) to sherpa-onnx Whisper ISO codes. */
const LANGUAGE_NAME_TO_ISO: Readonly<Record<LanguageName, string>> = {
  English: 'en',
  French: 'fr',
  Spanish: 'es',
  German: 'de',
  Italian: 'it',
  Portuguese: 'pt',
  Dutch: 'nl',
  Polish: 'pl',
  Arabic: 'ar',
  Chinese: 'zh',
  Japanese: 'ja',
  Korean: 'ko',
  Hindi: 'hi',
  Russian: 'ru',
  Turkish: 'tr',
  Swedish: 'sv',
  Indonesian: 'id',
  Finnish: 'fi',
  Vietnamese: 'vi',
  Hebrew: 'he',
  Ukrainian: 'uk',
  Greek: 'el',
  Malay: 'ms',
  Czech: 'cs',
  Romanian: 'ro',
  Danish: 'da',
  Hungarian: 'hu',
  Tamil: 'ta',
  Norwegian: 'no',
  Thai: 'th',
  Urdu: 'ur',
  Croatian: 'hr',
  Bulgarian: 'bg',
  Lithuanian: 'lt',
  Catalan: 'ca',
  Slovak: 'sk',
  Telugu: 'te',
  Persian: 'fa',
  Latvian: 'lv',
  Bengali: 'bn',
  Serbian: 'sr',
  Azerbaijani: 'az',
  Slovenian: 'sl',
  Kannada: 'kn',
  Estonian: 'et',
  Macedonian: 'mk',
  Icelandic: 'is',
  Armenian: 'hy',
  Nepali: 'ne',
  Bosnian: 'bs',
  Kazakh: 'kk',
  Albanian: 'sq',
  Swahili: 'sw',
  Galician: 'gl',
  Marathi: 'mr',
  Punjabi: 'pa',
  Sinhala: 'si',
  Khmer: 'km',
  Georgian: 'ka',
  Belarusian: 'be',
  Gujarati: 'gu',
  Amharic: 'am',
  Afrikaans: 'af',
  Tagalog: 'tl',
  Welsh: 'cy',
  Maltese: 'mt',
  Basque: 'eu',
  Luxembourgish: 'lb',
  'Haitian Creole': 'ht',
  Cantonese: 'zh',
  Malayalam: 'ml',
  Mongolian: 'mn'
}

const LOWER_NAME_TO_ISO: ReadonlyMap<string, string> = new Map(
  Object.entries(LANGUAGE_NAME_TO_ISO).map(([name, code]) => [name.toLowerCase(), code])
)

/** Whisper 99-language ISO codes recognized by sherpa-onnx OfflineWhisperModelConfig. */
const VALID_WHISPER_ISO_CODES: ReadonlySet<string> = new Set([
  ...Object.values(LANGUAGE_NAME_TO_ISO),
  'as',
  'ba',
  'bo',
  'br',
  'fo',
  'ha',
  'haw',
  'jw',
  'la',
  'ln',
  'lo',
  'mg',
  'mi',
  'my',
  'nn',
  'oc',
  'ps',
  'sa',
  'sd',
  'sn',
  'so',
  'su',
  'tg',
  'tk',
  'tt',
  'uz',
  'yi',
  'yo',
  'yue'
])

/**
 * Convert Settings' `asrLanguage` (or a BCP-47/ISO tag) to a sherpa-onnx Whisper ISO code.
 * `'auto'`, empty, or unknown values return `''`, enabling Whisper's native mel-spectrogram auto-detection.
 */
export function whisperIsoLanguageCode(setting: string | undefined | null): string {
  if (typeof setting !== 'string') return ''
  const trimmed = setting.trim().toLowerCase()
  if (!trimmed || trimmed === 'auto') return ''
  const byName = LOWER_NAME_TO_ISO.get(trimmed)
  if (byName) return byName
  if (VALID_WHISPER_ISO_CODES.has(trimmed)) return trimmed
  const primary = trimmed.split(/[-_]/)[0]
  if (primary && VALID_WHISPER_ISO_CODES.has(primary)) return primary
  return ''
}
