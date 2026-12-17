import { COHERE_MIN_CORES, COHERE_MIN_RAM_GB } from './cohere-device-tier'
import { adaptiveDeviceBudget, isUltraLowSpec, marketedRamGB } from './device-budget'

export type FreshAsrEngine = 'parakeet' | 'whisper' | 'cohere'

const GIB_BYTES = 1024 ** 3

/**
 * VAD v2 needs the decoded recording in one contiguous Float32Array after buffering its decoder slabs.
 * The 90-minute cap is roughly 330 MiB, so the assembly peak briefly approaches two copies. The import
 * may also be using the roughly 1.6 GiB Whisper host, so require 3 GiB free before choosing that quality
 * path. The legacy decoder stays bounded to one slab.
 * `os.freemem()` is conservative on Windows, which is the safe direction for an import admission gate.
 */
export const VAD_V2_MIN_FREE_MEMORY_BYTES = 3 * 1024 ** 3

/**
 * The optional import-only Whisper large-v3-turbo tier carries roughly 1.6 GB of weights before ONNX,
 * Electron, VAD PCM, and speaker-enrichment overhead. It is therefore never selected just because its
 * downloaded files exist: a current import must have both a 16 GiB machine and 5 GiB free at decoder
 * admission. The bundled Whisper-base floor remains available on every other machine.
 */
export const HIGH_MEMORY_WHISPER_IMPORT_MIN_TOTAL_MEMORY_BYTES = 16 * GIB_BYTES
export const HIGH_MEMORY_WHISPER_IMPORT_MIN_FREE_MEMORY_BYTES = 5 * GIB_BYTES

/** Unknown or invalid free-memory readings choose the bounded import path, never the whole-recording VAD. */
export function hasVadV2MemoryHeadroom(freeMemoryBytes: unknown): boolean {
  return (
    typeof freeMemoryBytes === 'number' &&
    Number.isFinite(freeMemoryBytes) &&
    freeMemoryBytes >= VAD_V2_MIN_FREE_MEMORY_BYTES
  )
}

/** Unknown, invalid, or changing OS memory readings must choose the compact import tier. */
export function hasHighMemoryWhisperImportHeadroom(totalMemoryBytes: unknown, freeMemoryBytes: unknown): boolean {
  return (
    typeof totalMemoryBytes === 'number' &&
    Number.isFinite(totalMemoryBytes) &&
    totalMemoryBytes >= HIGH_MEMORY_WHISPER_IMPORT_MIN_TOTAL_MEMORY_BYTES &&
    typeof freeMemoryBytes === 'number' &&
    Number.isFinite(freeMemoryBytes) &&
    freeMemoryBytes >= HIGH_MEMORY_WHISPER_IMPORT_MIN_FREE_MEMORY_BYTES
  )
}

/**
 * Fresh-setup default by hardware tier (LISTEN-FR-11). Parakeet is the default, but its recognizer alone
 * measured 1.2-1.5 GB RSS on one thread, which is about all the free RAM on a 4 GB laptop. So:
 * - ultra-low-end (2 cores or fewer, or 4 GB or less): Whisper, which runs as Whisper Base there;
 * - low-end that Cohere's own floor admits (8 GB and 4 cores): Cohere Transcribe 2 Nano;
 * - other low-end (for example 6 GB, or 3 cores): Whisper;
 * - mid-range and high-end: Parakeet.
 * An unknown reading never selects an engine by itself: a valid RAM or core reading that is already
 * ultra-low is enough for Whisper, but Cohere needs both readings, and otherwise Parakeet stays.
 */
export function preferredFreshAsrEngine(totalMemoryBytes: unknown, cpuCount?: unknown): FreshAsrEngine {
  const ramGB = typeof totalMemoryBytes === 'number' ? marketedRamGB(totalMemoryBytes) : 0
  const cores = typeof cpuCount === 'number' && Number.isFinite(cpuCount) && cpuCount > 0 ? Math.floor(cpuCount) : 0
  if (isUltraLowSpec(cores || NaN, ramGB)) return 'whisper'
  if (!ramGB || !cores) return 'parakeet'
  if (adaptiveDeviceBudget(cores, ramGB).tier !== 'low-end') return 'parakeet'
  return ramGB >= COHERE_MIN_RAM_GB && cores >= COHERE_MIN_CORES ? 'cohere' : 'whisper'
}
