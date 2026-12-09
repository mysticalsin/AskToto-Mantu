/**
 * Hardware-aware offline Cohere Transcribe 2 model manifest (sherpa-onnx int8) and pure selector.
 * Every model file is pinned to an exact 40-char HuggingFace commit SHA, byte length, and SHA-256 digest.
 */
import { listeningAsrThreads, marketedRamGB } from './device-budget'
import type { LanguageName } from './lang-id'

export interface CohereDeviceHardwareSpecs {
  totalMemoryBytes: number
  availableMemoryBytes: number
  cpuCores: number
  arch: string
  platform: string
  freeDiskBytes?: number | null
}

export type CohereDeviceTierId = 'cohere-transcribe-2-nano'

export interface CohereTierFile {
  readonly filename: string
  readonly bytes: number
  readonly sha256: string
}

export interface CohereDeviceTierSpec {
  readonly id: CohereDeviceTierId
  readonly label: string
  readonly license: 'Apache-2.0'
  readonly repo: string
  readonly revision: string
  readonly encoderFile: string
  readonly decoderFile: string
  readonly tokensFile: string
  readonly languages: readonly CohereIsoLanguage[]
  readonly files: readonly CohereTierFile[]
  readonly totalBytes: number
}

export type CohereIsoLanguage =
  | 'en'
  | 'fr'
  | 'de'
  | 'es'
  | 'it'
  | 'pt'
  | 'nl'
  | 'pl'
  | 'el'
  | 'ar'
  | 'zh'
  | 'ja'
  | 'ko'
  | 'vi'

export interface CohereHardwareDecision {
  eligible: boolean
  eligibleForRuntime: boolean
  recommended: boolean
  tierId: CohereDeviceTierId
  spec: CohereDeviceTierSpec
  ramGB: number
  availableGB: number
  cpuCores: number
  threads: number
  reason: string
}

export type CohereDeviceModelStatus = 'idle' | 'downloading' | 'ready' | 'error' | 'unavailable'

export interface CohereDeviceState {
  status: CohereDeviceModelStatus
  eligible: boolean
  recommended: boolean
  ready: boolean
  available: boolean
  recommendedTierId: CohereDeviceTierId
  installedTierId: CohereDeviceTierId | null
  activeTierId: CohereDeviceTierId | null
  label: string
  bytesTotal: number
  bytesDone: number
  progress: number
  ramGB: number
  cpuCores: number
  threads: number
  userRemoved: boolean
  reason: string
  error?: string
}

const GIB = 1024 ** 3

/**
 * Hardware floor for Cohere Transcribe 2 Nano INT8 (~623 MB on disk, ~1.05 GB ONNX arena in RAM).
 * Protects low-spec 4 GB PCs from paging while enabling smooth local transcription on 8 GB+ machines.
 */
export const COHERE_MIN_RAM_GB = 8
export const COHERE_MIN_CORES = 4
export const COHERE_MIN_AVAIL_BYTES = 2 * GIB
export const COHERE_MIN_DISK_BYTES = Math.round(1.2 * GIB)
export const COHERE_RUNTIME_FLOOR_BYTES = Math.round(1.5 * GIB)

export const COHERE_HIGH_SPEC_MIN_RAM_GB = 16
export const COHERE_HIGH_SPEC_MIN_CORES = 6

export const COHERE_SUPPORTED_LANGUAGES: readonly CohereIsoLanguage[] = [
  'en',
  'fr',
  'de',
  'es',
  'it',
  'pt',
  'nl',
  'pl',
  'el',
  'ar',
  'zh',
  'ja',
  'ko',
  'vi'
] as const

const COHERE_VALID_ISO: ReadonlySet<string> = new Set(COHERE_SUPPORTED_LANGUAGES)

function buildTierSpec(spec: Omit<CohereDeviceTierSpec, 'totalBytes'>): CohereDeviceTierSpec {
  const totalBytes = spec.files.reduce((sum, file) => sum + file.bytes, 0)
  return { ...spec, totalBytes }
}

/**
 * Cryptographically pinned upstream revision for Cohere Transcribe 2 Nano (450M, Apache-2.0, INT8 ONNX
 * for sherpa-onnx OfflineCohereTranscribeModelConfig). Verified bit-for-bit against commit 526805a3.
 */
export const COHERE_DEVICE_TIERS: Readonly<Record<CohereDeviceTierId, CohereDeviceTierSpec>> = {
  'cohere-transcribe-2-nano': buildTierSpec({
    id: 'cohere-transcribe-2-nano',
    label: 'Cohere Transcribe 2 Nano',
    license: 'Apache-2.0',
    repo: 'yeojeonghun/slopnote-cohere-transcribe-2-nano-sherpa-onnx-int8',
    revision: '526805a3c7ff57c0d598069576f1e0aad641a3e2',
    encoderFile: 'encoder.int8.onnx',
    decoderFile: 'decoder.int8.onnx',
    tokensFile: 'tokens.txt',
    languages: COHERE_SUPPORTED_LANGUAGES,
    files: [
      {
        filename: 'encoder.int8.onnx',
        bytes: 594_039,
        sha256: 'f7e236158a2e75eb7c7b20ab8d6cde4f30810bdb719e9637165a6bef8ac6c058'
      },
      {
        filename: 'encoder.int8.onnx.data',
        bytes: 496_539_648,
        sha256: 'e41d7868703762ecc2d0b971123301d6c3c5d89089b0ffa6870991a1acd6a711'
      },
      {
        filename: 'decoder.int8.onnx',
        bytes: 125_970_335,
        sha256: '5aabe5d9969de472ca82967cdf5d90ee69e8b6e43edac54dc283095bd5d8971d'
      },
      {
        filename: 'tokens.txt',
        bytes: 207_432,
        sha256: '21ab6cd6f8e45f78021764f2e904e66434ff3a82508463a7f0a218eada320899'
      }
    ]
  })
}

/** Descending quality order for runtime selection across installed Cohere tiers. */
export const COHERE_TIER_PRIORITY: readonly CohereDeviceTierId[] = ['cohere-transcribe-2-nano']

export function cohereTierFileUrl(spec: CohereDeviceTierSpec, file: CohereTierFile): string {
  return `https://huggingface.co/${spec.repo}/resolve/${spec.revision}/${file.filename}`
}

/**
 * Pure device-spec evaluator for Cohere Transcribe 2.
 * - >= 8 GB RAM, >= 4 cores, >= 2.0 GB available RAM, >= 1.2 GB free disk (when known) -> eligible.
 * - Thread budget scales cleanly from 2 threads (8 GB / 4-core laptops) up to 4 threads (16 GB+ / 6+ cores).
 * - < 8 GB RAM (e.g. 4 GB RAM PC) stays protected on compact Whisper Base / Parakeet.
 */
export function evaluateCohereHardware(specs: CohereDeviceHardwareSpecs): CohereHardwareDecision {
  const ramGB = marketedRamGB(specs.totalMemoryBytes)
  const avail =
    Number.isFinite(specs.availableMemoryBytes) && specs.availableMemoryBytes > 0 ? specs.availableMemoryBytes : 0
  const availableGB = Math.round((avail / GIB) * 10) / 10
  const cpuCores = Number.isFinite(specs.cpuCores) && specs.cpuCores > 0 ? Math.floor(specs.cpuCores) : 1
  const freeDisk =
    specs.freeDiskBytes !== undefined && specs.freeDiskBytes !== null && Number.isFinite(specs.freeDiskBytes)
      ? Math.max(0, specs.freeDiskBytes)
      : null

  const spec = COHERE_DEVICE_TIERS['cohere-transcribe-2-nano']
  const eligibleForRuntime =
    ramGB >= COHERE_MIN_RAM_GB &&
    cpuCores >= COHERE_MIN_CORES &&
    avail >= COHERE_RUNTIME_FLOOR_BYTES
  const eligible =
    ramGB >= COHERE_MIN_RAM_GB &&
    cpuCores >= COHERE_MIN_CORES &&
    avail >= COHERE_MIN_AVAIL_BYTES &&
    (freeDisk === null || freeDisk >= COHERE_MIN_DISK_BYTES)

  const highSpec = eligible && ramGB >= COHERE_HIGH_SPEC_MIN_RAM_GB && cpuCores >= COHERE_HIGH_SPEC_MIN_CORES
  const highSpecRuntime =
    eligibleForRuntime && ramGB >= COHERE_HIGH_SPEC_MIN_RAM_GB && cpuCores >= COHERE_HIGH_SPEC_MIN_CORES
  const baseThreads = listeningAsrThreads(cpuCores, ramGB)
  const threads = highSpecRuntime ? Math.min(4, Math.max(2, baseThreads)) : Math.min(2, Math.max(1, baseThreads))

  const reason = eligible
    ? highSpec
      ? `High-spec device (${ramGB} GB RAM, ${cpuCores} cores): ready for ${spec.label} (${threads} threads)`
      : `Balanced device (${ramGB} GB RAM, ${cpuCores} cores): ready for ${spec.label} (${threads} threads)`
    : ramGB < COHERE_MIN_RAM_GB || cpuCores < COHERE_MIN_CORES
      ? `Requires >= ${COHERE_MIN_RAM_GB} GB RAM and >= ${COHERE_MIN_CORES} cores; staying on compact Whisper Base / Parakeet`
      : freeDisk !== null && freeDisk < COHERE_MIN_DISK_BYTES
        ? 'Needs at least 1.2 GB free disk space for Cohere Transcribe 2 Nano'
        : 'Low free memory right now; staying on compact Whisper Base / Parakeet'

  return {
    eligible,
    eligibleForRuntime,
    recommended: highSpec,
    tierId: spec.id,
    spec,
    ramGB,
    availableGB,
    cpuCores,
    threads,
    reason
  }
}

const COHERE_LANGUAGE_NAME_TO_ISO: Readonly<Partial<Record<LanguageName, CohereIsoLanguage>>> = {
  English: 'en',
  French: 'fr',
  German: 'de',
  Spanish: 'es',
  Italian: 'it',
  Portuguese: 'pt',
  Dutch: 'nl',
  Polish: 'pl',
  Greek: 'el',
  Arabic: 'ar',
  Chinese: 'zh',
  Cantonese: 'zh',
  Japanese: 'ja',
  Korean: 'ko',
  Vietnamese: 'vi'
}

const LOWER_COHERE_NAME_TO_ISO: ReadonlyMap<string, CohereIsoLanguage> = new Map(
  Object.entries(COHERE_LANGUAGE_NAME_TO_ISO)
    .filter((entry): entry is [string, CohereIsoLanguage] => typeof entry[1] === 'string')
    .map(([name, code]) => [name.toLowerCase(), code])
)

function parseSingleCohereLang(value: string | undefined | null): CohereIsoLanguage | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim().toLowerCase()
  if (!trimmed || trimmed === 'auto') return null
  const byName = LOWER_COHERE_NAME_TO_ISO.get(trimmed)
  if (byName) return byName
  if (COHERE_VALID_ISO.has(trimmed)) return trimmed as CohereIsoLanguage
  const primary = trimmed.split(/[-_]/)[0]
  if (primary && COHERE_VALID_ISO.has(primary)) return primary as CohereIsoLanguage
  return null
}

/**
 * Resolve Settings `asrLanguage` (or BCP-47/ISO tag) to a valid Cohere Transcribe 2 ISO code.
 * sherpa-onnx requires an explicit non-empty language token for Cohere Transcribe, so `'auto'`,
 * empty, or unsupported languages fall back to `fallbackLocale` (when supported) and then `'en'`.
 */
export function cohereIsoLanguageCode(
  setting: string | undefined | null,
  fallbackLocale?: string | null
): CohereIsoLanguage {
  return parseSingleCohereLang(setting) ?? parseSingleCohereLang(fallbackLocale) ?? 'en'
}
