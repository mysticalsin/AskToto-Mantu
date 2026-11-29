export type FreshAsrEngine = 'parakeet' | 'whisper'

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

/** Parakeet stays ahead of a live window on a machine with this much memory and this many cores. */
export const PARAKEET_INSTALL_MIN_MEMORY_BYTES = 8 * GIB_BYTES
export const PARAKEET_INSTALL_MIN_CORES = 4

/**
 * The engine a fresh install should download. Parakeet is the accurate model when the machine can
 * keep up. A smaller machine, or one whose memory cannot be read, gets Whisper so setup stays light
 * and listening can start. A missing core count does not by itself reject a machine that has the memory.
 * `verifyDeviceAsrFit` remains the measured check after a decode. An explicit or managed choice wins.
 */
export function preferredFreshAsrEngine(totalMemoryBytes: unknown, cpuCount?: unknown): FreshAsrEngine {
  const ram =
    typeof totalMemoryBytes === 'number' &&
    Number.isFinite(totalMemoryBytes) &&
    totalMemoryBytes >= PARAKEET_INSTALL_MIN_MEMORY_BYTES
  if (!ram) return 'whisper'
  if (cpuCount === undefined) return 'parakeet'
  const cores = typeof cpuCount === 'number' && Number.isFinite(cpuCount) ? Math.floor(cpuCount) : 0
  return cores >= PARAKEET_INSTALL_MIN_CORES ? 'parakeet' : 'whisper'
}
