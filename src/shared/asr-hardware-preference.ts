import { isUltraLowSpec, marketedRamGB } from './device-budget'
import { SPEECH_MODELS } from './speech-model-table'
import { whisperIsoLanguageCode } from './whisper-device-tier'

export type FreshAsrEngine = 'parakeet' | 'whisper' | 'cohere' | 'tinyasr'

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
 * Fresh-setup default by hardware tier (LISTEN-FR-11), from measurements of 2026-12-22:
 * - 6 cores and 16 GB or more: Parakeet v3 (best English, about 2 GB of memory while it runs);
 * - 8 GB and 4 cores: Cohere Transcribe 2 Nano (half the processor time of Whisper Base, far fewer errors),
 *   when the computer's language is one it was measured on;
 * - everything else (what used to get Whisper Base): TinyASR when the computer's language is one it was measured
 *   on or is unknown (measured 2026-12-30), else Whisper.
 * An unknown reading never selects an engine by itself: a valid RAM or core reading that is already
 * ultra-low is enough for the light model, but Cohere needs both readings, and otherwise Parakeet stays.
 */
export function preferredFreshAsrEngine(
  totalMemoryBytes: unknown,
  cpuCount?: unknown,
  osLocale?: string | null
): FreshAsrEngine {
  const ramGB = typeof totalMemoryBytes === 'number' ? marketedRamGB(totalMemoryBytes) : 0
  const cores = typeof cpuCount === 'number' && Number.isFinite(cpuCount) && cpuCount > 0 ? Math.floor(cpuCount) : 0
  const language = whisperIsoLanguageCode(osLocale)
  const measured = (engine: string): boolean =>
    !language || SPEECH_MODELS.find((row) => row.engine === engine)!.autoLanguages!.includes(language)
  const light = (): FreshAsrEngine => (measured('tinyasr') ? 'tinyasr' : 'whisper')
  if (isUltraLowSpec(cores || NaN, ramGB)) return light()
  if (!ramGB || !cores) return 'parakeet'
  const [parakeet, cohere] = ['parakeet', 'cohere'].map((engine) => SPEECH_MODELS.find((row) => row.engine === engine)!)
  if (ramGB >= parakeet.minRamGB && cores >= parakeet.minCores) return 'parakeet'
  return ramGB >= cohere.minRamGB && cores >= cohere.minCores && measured('cohere') ? 'cohere' : light()
}
