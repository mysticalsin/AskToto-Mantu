/**
 * The speech-to-text models Métis can run on device, as data. A new measurement changes rows here only.
 * The floors are the ones the provisioners already apply; `costVsBase` is the processor time a model needs
 * relative to Whisper Base on the same machine, and stays null until it has been measured.
 */
import {
  COHERE_DEVICE_TIERS,
  COHERE_MIN_AVAIL_BYTES,
  COHERE_MIN_CORES,
  COHERE_MIN_DISK_BYTES,
  COHERE_MIN_RAM_GB,
  COHERE_SUPPORTED_LANGUAGES
} from './cohere-device-tier'
import { PARAKEET_LANGUAGES } from './parakeet-languages'
import { TINYASR_LANGUAGES, tinyAsrFilesFor } from './tinyasr-packs'
import {
  WHISPER_DEVICE_TIERS,
  WHISPER_TIER_SMALL_MIN_AVAIL_BYTES,
  WHISPER_TIER_SMALL_MIN_CORES,
  WHISPER_TIER_SMALL_MIN_DISK_BYTES,
  WHISPER_TIER_SMALL_MIN_RAM_GB,
  WHISPER_TIER_TURBO_MIN_AVAIL_BYTES,
  WHISPER_TIER_TURBO_MIN_CORES,
  WHISPER_TIER_TURBO_MIN_DISK_BYTES,
  WHISPER_TIER_TURBO_MIN_RAM_GB,
  whisperIsoLanguageCode
} from './whisper-device-tier'

export type SpeechModelEngine = 'whisper' | 'cohere' | 'parakeet' | 'tinyasr'

export type SpeechModelId =
  | 'whisper-base'
  | 'whisper-small'
  | 'whisper-turbo'
  | 'cohere-transcribe-2-nano'
  | 'parakeet-v3'
  | 'tinyasr-v1'

export interface SpeechModelRow {
  readonly id: SpeechModelId
  readonly engine: SpeechModelEngine
  readonly label: string
  readonly downloadBytes: number
  readonly minRamGB: number
  readonly minCores: number
  readonly minFreeMemoryBytes: number
  readonly minFreeDiskBytes: number
  /** ISO 639-1 codes, or every language. */
  readonly languages: 'all' | readonly string[]
  readonly detectsLanguage: boolean
  /** False: a person may download and use it, Métis never picks it by itself. */
  readonly automatic?: false
  /** Picked by itself only for these languages, the ones it was measured on. A wrong language hint given in
   *  them still writes the spoken language (checked 2026-12-23), so they are safe when the language is automatic. */
  readonly autoLanguages?: readonly string[]
  /** Higher is better. */
  readonly quality: number
  readonly costVsBase: number | null
}

/** Pinned total of the Parakeet speech pack; main owns the per-file pins. */
const PARAKEET_PACK_BYTES = 671_607_391
const PARAKEET_MIN_CORES = 6
const PARAKEET_MIN_RAM_GB = 16
/** What 'auto' downloads on an English or French computer. */
const TINYASR_DOWNLOAD_BYTES = tinyAsrFilesFor('auto', 'en').reduce((sum, file) => sum + file.bytes, 0)

export const SPEECH_MODELS: readonly SpeechModelRow[] = [
  {
    id: 'whisper-base',
    engine: 'whisper',
    label: WHISPER_DEVICE_TIERS['whisper-base'].label,
    downloadBytes: WHISPER_DEVICE_TIERS['whisper-base'].totalBytes,
    minRamGB: 0,
    minCores: 1,
    minFreeMemoryBytes: 0,
    minFreeDiskBytes: WHISPER_DEVICE_TIERS['whisper-base'].totalBytes,
    languages: 'all',
    detectsLanguage: true,
    quality: 1,
    costVsBase: 1
  },
  {
    id: 'tinyasr-v1',
    engine: 'tinyasr',
    label: 'TinyASR',
    downloadBytes: TINYASR_DOWNLOAD_BYTES,
    minRamGB: 0,
    minCores: 1,
    minFreeMemoryBytes: 0,
    minFreeDiskBytes: TINYASR_DOWNLOAD_BYTES,
    languages: TINYASR_LANGUAGES,
    detectsLanguage: true,
    autoLanguages: ['en', 'fr'],
    quality: 2,
    costVsBase: 0.23
  },
  {
    id: 'whisper-small',
    engine: 'whisper',
    label: WHISPER_DEVICE_TIERS['whisper-small'].label,
    downloadBytes: WHISPER_DEVICE_TIERS['whisper-small'].totalBytes,
    minRamGB: WHISPER_TIER_SMALL_MIN_RAM_GB,
    minCores: WHISPER_TIER_SMALL_MIN_CORES,
    minFreeMemoryBytes: WHISPER_TIER_SMALL_MIN_AVAIL_BYTES,
    minFreeDiskBytes: WHISPER_TIER_SMALL_MIN_DISK_BYTES,
    languages: 'all',
    detectsLanguage: true,
    quality: 2,
    automatic: false,
    costVsBase: 2.7
  },
  {
    id: 'cohere-transcribe-2-nano',
    engine: 'cohere',
    label: COHERE_DEVICE_TIERS['cohere-transcribe-2-nano'].label,
    downloadBytes: COHERE_DEVICE_TIERS['cohere-transcribe-2-nano'].totalBytes,
    minRamGB: COHERE_MIN_RAM_GB,
    minCores: COHERE_MIN_CORES,
    minFreeMemoryBytes: COHERE_MIN_AVAIL_BYTES,
    minFreeDiskBytes: COHERE_MIN_DISK_BYTES,
    languages: COHERE_SUPPORTED_LANGUAGES,
    detectsLanguage: false,
    autoLanguages: ['en', 'fr'],
    quality: 3,
    costVsBase: 0.49
  },
  {
    id: 'whisper-turbo',
    engine: 'whisper',
    label: WHISPER_DEVICE_TIERS['whisper-turbo'].label,
    downloadBytes: WHISPER_DEVICE_TIERS['whisper-turbo'].totalBytes,
    minRamGB: WHISPER_TIER_TURBO_MIN_RAM_GB,
    minCores: WHISPER_TIER_TURBO_MIN_CORES,
    minFreeMemoryBytes: WHISPER_TIER_TURBO_MIN_AVAIL_BYTES,
    minFreeDiskBytes: WHISPER_TIER_TURBO_MIN_DISK_BYTES,
    languages: 'all',
    detectsLanguage: true,
    quality: 4,
    costVsBase: null
  },
  {
    id: 'parakeet-v3',
    engine: 'parakeet',
    label: 'Parakeet v3',
    downloadBytes: PARAKEET_PACK_BYTES,
    minRamGB: PARAKEET_MIN_RAM_GB,
    minCores: PARAKEET_MIN_CORES,
    minFreeMemoryBytes: 0,
    minFreeDiskBytes: PARAKEET_PACK_BYTES,
    languages: [...PARAKEET_LANGUAGES].map(whisperIsoLanguageCode),
    detectsLanguage: true,
    quality: 5,
    costVsBase: 0.62
  }
]
