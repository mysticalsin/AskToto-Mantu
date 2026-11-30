/**
 * Hardware-tiered speech & dictation model selector.
 *
 * Core law ("better the machine, better the speech model"):
 * - Very low-end devices (<= 4 cores OR <= 8 GB RAM OR < 2.5 GB available RAM) default to
 *   `superwhisper/s1-mini` (pinned Q4_K_M GGUF, 484 MB, Apache-2.0, <= 2 threads) paired with the
 *   lightest fitting ASR engine across Métis's 3 speech options (Apple Speech / Whisper Base int8 / Parakeet int8).
 * - Balanced mid-range devices scale up automatically to Whisper Small (375 MB) / Parakeet TDT v3.
 * - High-end devices (>= 16 GB RAM, >= 6 cores, >= 4 GB avail) scale up to Whisper Large v3 Turbo (1.04 GB).
 *
 * Pure module: zero OS/Electron side effects, deterministic, monotonic over hardware capability.
 */
import { listeningAsrThreads, marketedRamGB } from './device-budget'
import {
  recommendWhisperDeviceTier,
  WHISPER_TIER_SMALL_MIN_AVAIL_BYTES,
  WHISPER_TIER_SMALL_MIN_RAM_GB,
  WHISPER_TIER_TURBO_MIN_AVAIL_BYTES,
  WHISPER_TIER_TURBO_MIN_CORES,
  WHISPER_TIER_TURBO_MIN_DISK_BYTES,
  WHISPER_TIER_TURBO_MIN_RAM_GB,
  type DeviceHardwareSpecs,
  type WhisperDeviceTierId,
  type WhisperDeviceTierRecommendation
} from './whisper-device-tier'

export type SpeechEngineOption = 'parakeet' | 'whisper' | 'apple'
export type SpeechHardwareClass = 'very-low-end' | 'balanced' | 'high-end'
export type SpeechCleanupModelId = 'superwhisper/s1-mini' | 'qwen3.5-0.8b' | 'qwen3.5-4b'

export interface S1MiniModelSpec {
  readonly id: 'superwhisper/s1-mini'
  readonly label: string
  readonly repo: string
  readonly revision: string
  readonly filename: string
  readonly bytes: number
  readonly sha256: string
  readonly license: 'Apache-2.0'
  readonly ctxSize: number
  readonly maxThreads: number
  readonly url: string
}

/**
 * Cryptographically pinned upstream revision for superwhisper/s1-mini-GGUF (Apache-2.0).
 * Verified from HuggingFace tree API at commit 34add00a48a2e5d24e5a4ee5405a99620a3a240c.
 */
export const SUPERWHISPER_S1_MINI_SPEC: S1MiniModelSpec = {
  id: 'superwhisper/s1-mini',
  label: 'Superwhisper S1-mini (Low-End Speech)',
  repo: 'superwhisper/s1-mini-GGUF',
  revision: '34add00a48a2e5d24e5a4ee5405a99620a3a240c',
  filename: 's1-mini-q4_k_m.gguf',
  bytes: 484_219_808,
  sha256: '3b41ebe2502cbd03e811d5d16b022f5ab551eda58d62597d152f89535003c634',
  license: 'Apache-2.0',
  ctxSize: 4096,
  maxThreads: 2,
  url: 'https://huggingface.co/superwhisper/s1-mini-GGUF/resolve/34add00a48a2e5d24e5a4ee5405a99620a3a240c/s1-mini-q4_k_m.gguf'
}

export interface HardwareSpeechProfile {
  hardwareClass: SpeechHardwareClass
  /** Monotonic quality rank: 1 = very-low-end, 2 = balanced, 3 = high-end. */
  qualityRank: 1 | 2 | 3
  /** True by default on very-low-end hardware (<= 4 cores or <= 8 GB RAM or tight memory). */
  s1MiniDefaultActive: boolean
  speechCleanupModel: SpeechCleanupModelId
  /** Ordered preference across Métis's 3 speech engine options for this machine. */
  engineOrder: readonly SpeechEngineOption[]
  recommendedEngine: SpeechEngineOption
  whisperTier: WhisperDeviceTierRecommendation
  asrThreads: number
  ramGB: number
  cpuCores: number
  reason: string
}

export interface SpeechProfileSelectionOptions {
  /** Subset of the 3 speech engines currently available/installed on this device. */
  availableEngines?: readonly SpeechEngineOption[]
}

export const LOW_END_MAX_CORES = 4
export const LOW_END_MAX_RAM_GB = 8

const TIER_RANK: Readonly<Record<WhisperDeviceTierId, 1 | 2 | 3>> = {
  'whisper-base': 1,
  'whisper-small': 2,
  'whisper-turbo': 3
}

export function isS1MiniSha256Match(actualHex: string): boolean {
  return typeof actualHex === 'string' && actualHex.trim().toLowerCase() === SUPERWHISPER_S1_MINI_SPEC.sha256
}

export function classifySpeechHardware(specs: DeviceHardwareSpecs): SpeechHardwareClass {
  const ramGB = marketedRamGB(specs.totalMemoryBytes)
  const avail =
    Number.isFinite(specs.availableMemoryBytes) && specs.availableMemoryBytes > 0 ? specs.availableMemoryBytes : 0
  const cores = Number.isFinite(specs.cpuCores) && specs.cpuCores > 0 ? Math.floor(specs.cpuCores) : 1
  const freeDisk =
    specs.freeDiskBytes !== undefined && specs.freeDiskBytes !== null && Number.isFinite(specs.freeDiskBytes)
      ? Math.max(0, specs.freeDiskBytes)
      : null

  if (
    ramGB >= WHISPER_TIER_TURBO_MIN_RAM_GB &&
    cores >= WHISPER_TIER_TURBO_MIN_CORES &&
    avail >= WHISPER_TIER_TURBO_MIN_AVAIL_BYTES &&
    (freeDisk === null || freeDisk >= WHISPER_TIER_TURBO_MIN_DISK_BYTES)
  ) {
    return 'high-end'
  }
  if (
    ramGB >= WHISPER_TIER_SMALL_MIN_RAM_GB &&
    cores > LOW_END_MAX_CORES &&
    avail >= WHISPER_TIER_SMALL_MIN_AVAIL_BYTES
  ) {
    return 'balanced'
  }
  return 'very-low-end'
}

function enginePreferenceOrder(
  hardwareClass: SpeechHardwareClass,
  platform: string
): readonly SpeechEngineOption[] {
  const isMac = platform === 'darwin'
  if (hardwareClass === 'very-low-end') {
    // Low-end: prefer zero-RAM Apple Speech on macOS, then compact Whisper Base int8, then Parakeet int8.
    return isMac ? ['apple', 'whisper', 'parakeet'] : ['whisper', 'parakeet']
  }
  if (hardwareClass === 'balanced') {
    return isMac ? ['parakeet', 'whisper', 'apple'] : ['parakeet', 'whisper']
  }
  // High-end: Whisper Large v3 Turbo (99 languages) + Parakeet TDT v3 both run effortlessly.
  return isMac ? ['whisper', 'parakeet', 'apple'] : ['whisper', 'parakeet']
}

/**
 * Compute the default speech engine, Whisper tier, thread budget, and speech cleanup model for a device.
 * Guarantees monotonicity: better hardware never receives a lower quality rank.
 */
export function selectHardwareSpeechProfile(
  specs: DeviceHardwareSpecs,
  options: SpeechProfileSelectionOptions = {}
): HardwareSpeechProfile {
  const ramGB = marketedRamGB(specs.totalMemoryBytes)
  const cpuCores = Number.isFinite(specs.cpuCores) && specs.cpuCores > 0 ? Math.floor(specs.cpuCores) : 1
  const whisperTier = recommendWhisperDeviceTier(specs)
  const rawClass = classifySpeechHardware(specs)

  // Never outrank the underlying Whisper tier if disk/RAM forced Whisper down to base.
  const whisperRank = TIER_RANK[whisperTier.tierId]
  const rawRank: 1 | 2 | 3 = rawClass === 'high-end' ? 3 : rawClass === 'balanced' ? 2 : 1
  const qualityRank = Math.min(rawRank, whisperRank) as 1 | 2 | 3
  const hardwareClass: SpeechHardwareClass =
    qualityRank === 3 ? 'high-end' : qualityRank === 2 ? 'balanced' : 'very-low-end'

  const s1MiniDefaultActive = hardwareClass === 'very-low-end'
  const speechCleanupModel: SpeechCleanupModelId =
    hardwareClass === 'very-low-end'
      ? 'superwhisper/s1-mini'
      : hardwareClass === 'high-end' || ramGB >= 12
        ? 'qwen3.5-4b'
        : 'qwen3.5-0.8b'

  const baseOrder = enginePreferenceOrder(hardwareClass, specs.platform)
  const available = options.availableEngines
    ? baseOrder.filter((engine) => options.availableEngines!.includes(engine))
    : baseOrder
  const engineOrder = available.length > 0 ? available : baseOrder
  const recommendedEngine = engineOrder[0]
  const asrThreads = s1MiniDefaultActive
    ? Math.min(SUPERWHISPER_S1_MINI_SPEC.maxThreads, listeningAsrThreads(cpuCores, ramGB))
    : listeningAsrThreads(cpuCores, ramGB)

  const reason =
    hardwareClass === 'very-low-end'
      ? `Low-end default (${cpuCores} cores, ${ramGB} GB RAM): superwhisper/s1-mini + ${whisperTier.spec.label} (${asrThreads} threads)`
      : hardwareClass === 'balanced'
        ? `Balanced device (${cpuCores} cores, ${ramGB} GB RAM): ${whisperTier.spec.label} + ${speechCleanupModel}`
        : `High-end device (${cpuCores} cores, ${ramGB} GB RAM): ${whisperTier.spec.label} + ${speechCleanupModel}`

  return {
    hardwareClass,
    qualityRank,
    s1MiniDefaultActive,
    speechCleanupModel,
    engineOrder,
    recommendedEngine,
    whisperTier,
    asrThreads,
    ramGB,
    cpuCores,
    reason
  }
}
