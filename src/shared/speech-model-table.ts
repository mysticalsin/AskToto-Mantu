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
import {
  WHISPER_DEVICE_TIERS,
  WHISPER_TIER_SMALL_MIN_AVAIL_BYTES,
  WHISPER_TIER_SMALL_MIN_DISK_BYTES,
  WHISPER_TIER_SMALL_MIN_RAM_GB,
  WHISPER_TIER_TURBO_MIN_AVAIL_BYTES,
  WHISPER_TIER_TURBO_MIN_CORES,
  WHISPER_TIER_TURBO_MIN_DISK_BYTES,
  WHISPER_TIER_TURBO_MIN_RAM_GB,
  whisperIsoLanguageCode
} from './whisper-device-tier'

export type SpeechModelEngine = 'whisper' | 'cohere' | 'parakeet'

export type SpeechModelId =
  | 'whisper-base'
  | 'whisper-small'
  | 'whisper-turbo'
  | 'cohere-transcribe-2-nano'
  | 'parakeet-v3'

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
  /** Higher is better. */
  readonly quality: number
  readonly costVsBase: number | null
}

/** Pinned total of the Parakeet speech pack; main owns the per-file pins. */
const PARAKEET_PACK_BYTES = 670_576_835
/** More than 4 cores and more than 8 GB: the machines the low-end device budget does not cover. */
const PARAKEET_MIN_CORES = 5
const PARAKEET_MIN_RAM_GB = 9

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
    id: 'whisper-small',
    engine: 'whisper',
    label: WHISPER_DEVICE_TIERS['whisper-small'].label,
    downloadBytes: WHISPER_DEVICE_TIERS['whisper-small'].totalBytes,
    minRamGB: WHISPER_TIER_SMALL_MIN_RAM_GB,
    minCores: 5,
    minFreeMemoryBytes: WHISPER_TIER_SMALL_MIN_AVAIL_BYTES,
    minFreeDiskBytes: WHISPER_TIER_SMALL_MIN_DISK_BYTES,
    languages: 'all',
    detectsLanguage: true,
    quality: 2,
    costVsBase: null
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
    quality: 3,
    costVsBase: null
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
    label: 'Parakeet Ultra',
    downloadBytes: PARAKEET_PACK_BYTES,
    minRamGB: PARAKEET_MIN_RAM_GB,
    minCores: PARAKEET_MIN_CORES,
    minFreeMemoryBytes: 0,
    minFreeDiskBytes: PARAKEET_PACK_BYTES,
    languages: [...PARAKEET_LANGUAGES].map(whisperIsoLanguageCode),
    detectsLanguage: true,
    quality: 5,
    costVsBase: null
  }
]
