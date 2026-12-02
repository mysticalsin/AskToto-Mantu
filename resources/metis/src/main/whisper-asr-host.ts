/**
 * whisper-asr-host.ts — the utilityProcess child that owns the @huggingface/transformers stack.
 *
 * MQA-234: sherpa-onnx-node and onnxruntime-node both ship an `onnxruntime` DLL under the same name.
 * On Windows, whichever loads SECOND into a process is broken — transformers-after-sherpa dies at
 * require() with ERR_DLOPEN_FAILED, and sherpa-after-transformers loads but crashes the whole app
 * natively on its first decode (both directions proven in the packaged main process; the load-order
 * "fix" was shipped and reverted the same day when the packaged-ASR gate caught the crash). The only
 * correct shape is process isolation: THIS child requires transformers/onnxruntime-node and never
 * touches sherpa; the main process keeps sherpa (Parakeet, speaker-id) and never requires transformers.
 *
 * Protocol (over process.parentPort):
 *   in : { type: 'init', modelsPath: string }                       — where the bundled models live
 *   in : { type: 'transcribe', id: number, pcm: ArrayBuffer,        — one 16kHz mono f32 window
 *          language?: string, task?: string }
 *   out: { type: 'ready' } | { type: 'result', id, text } | { type: 'error', id?, message }
 *
 * The model pipeline loads lazily on the first transcribe and is memoized; a load failure is reported
 * per-request so the parent's existing Parakeet fallback (index.ts's import `transcribe` seam) keeps
 * its "an engine choice must never fail an import" guarantee.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
import { existsSync } from 'node:fs'
import { cpus, freemem, totalmem } from 'node:os'
import { join } from 'node:path'
import { selectHardwareSpeechProfile } from '../shared/speech-hardware-tier'
import {
  buildWhisperDecoderInputIds,
  buildWhisperInitialPrompt,
  stripWhisperPromptPrefix
} from '../shared/asr-vocabulary'
import { isFaintAudioHallucination } from '../shared/faint-transcript-filter'
import { chunkRms } from './silence-gate'

// Model tiers, best-first. large-v3-turbo is the near-Plaud-quality tier (benchmarked on this class of
// hardware at ~1.5x realtime CPU — a VAD-trimmed 31-min meeting decodes in ~15 min) but its ~1.6GB of
// weights only exist where the WebGPU ASR tier was provisioned (fetch-models.mjs, ASKTOTO_INCLUDE_WEBGPU_ASR
// or a later in-app download). whisper-base is the always-bundled floor. A fetched high tier is usable
// only after the main process admits the specific import against its current memory snapshot.
const MODEL_TIERS = [
  {
    id: 'onnx-community/whisper-large-v3-turbo',
    // The exact dtype pair benchmarked: fp16 encoder + q4 merged decoder — what the provisioned files are.
    dtype: { encoder_model: 'fp16', decoder_model_merged: 'q4' } as const
  },
  { id: 'Xenova/whisper-base', dtype: 'q8' as const }
]
const MODEL_REVISION = 'main'

/** The best admitted tier whose files are actually present, else the always-bundled floor. */
function resolveTier(dir: string | null): (typeof MODEL_TIERS)[number] {
  return tierAndRoot(dir).tier
}

/**
 * The best tier present in EITHER root, and the root it was found in. transformers.js takes a single
 * localModelPath, so the caller needs both answers together — otherwise it can select the fetched high
 * tier and then point the loader at the packaged directory, which does not contain it.
 *
 * Searched tier-major, best first, checking the fetched profile before the package. The floor lives only
 * in the package and the high tier only in the profile today, but writing it this way keeps neither of
 * those assumptions load-bearing.
 */
function tierAndRoot(dir: string | null): { tier: (typeof MODEL_TIERS)[number]; root: string | null } {
  for (const tier of MODEL_TIERS) {
    // The large tier is an optional downloaded payload. Never accept a high-tier directory in the
    // package root: only the parent may grant the fetched root after its current host-start admission.
    const roots =
      tier === MODEL_TIERS[0]
        ? allowHighMemoryTier && fetchedModelsPath
          ? [fetchedModelsPath]
          : []
        : [dir, fetchedModelsPath]
    for (const root of roots) {
      if (root && existsSync(join(root, tier.id))) return { tier, root }
    }
  }
  return { tier: MODEL_TIERS[MODEL_TIERS.length - 1], root: dir }
}

let modelsPath: string | null = null
/** Per-user profile root for models fetched after install (MQA-247). */
let fetchedModelsPath: string | null = null
/** Set once at import decoder admission by the parent; absent/invalid input is deliberately compact. */
let allowHighMemoryTier = false
let transformersModule: any = undefined // undefined = unprobed, null = probed and failed
let asr: any = null
let loadingAsr: Promise<any> | null = null

function loadTransformers(): any | null {
  if (transformersModule !== undefined) return transformersModule
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    transformersModule = require('@huggingface/transformers')
  } catch (e) {
    transformersModule = null
    // Surfaced per-request below; also to stderr so the parent's utilityProcess stdio capture sees it.
    console.error('[whisper-asr-host] transformers failed to load:', (e as Error)?.message || String(e))
  }
  return transformersModule
}

export function whisperSessionOptions(
  cpuCount: number = cpus().length,
  totalMemoryBytes?: number,
  availableMemoryBytes?: number
): { intraOpNumThreads: number; interOpNumThreads: 1 } {
  const total = totalMemoryBytes ?? totalmem()
  const avail =
    availableMemoryBytes ?? (totalMemoryBytes === undefined ? freemem() : Math.round(total * 0.5))
  return {
    intraOpNumThreads: selectHardwareSpeechProfile({
      totalMemoryBytes: total,
      availableMemoryBytes: avail,
      cpuCores: cpuCount,
      arch: process.arch,
      platform: process.platform
    }).asrThreads,
    interOpNumThreads: 1
  }
}

async function ensureAsr(): Promise<any> {
  if (asr) return asr
  if (loadingAsr) return loadingAsr
  const mod = loadTransformers()
  if (!mod || !modelsPath) {
    throw new Error('Could not load the transcription files. Check your connection and try again.')
  }
  const { pipeline, env } = mod
  env.allowLocalModels = true
  const { tier, root } = tierAndRoot(modelsPath)
  // Point the loader at the root that actually holds the selected tier, never unconditionally at the
  // packaged one — selecting the fetched high tier and loading from the package would find nothing.
  env.localModelPath = root ?? modelsPath
  env.allowRemoteModels = false // offline-only, same guarantee as the renderer's bundled worker
  env.useBrowserCache = false
  console.error(`[whisper-asr-host] loading ${tier.id} from ${root ?? modelsPath}`)
  loadingAsr = pipeline('automatic-speech-recognition', tier.id, {
    dtype: tier.dtype,
    revision: MODEL_REVISION,
    session_options: whisperSessionOptions()
  })
    .then((p: any) => {
      asr = p
      return p
    })
    .catch((e: unknown) => {
      // Mirrors parakeet.ts's/the pre-MQA-234 whisper-import.ts reinstall-guidance pattern: a caller (the
      // renderer's error toast) needs an actionable message, not transformers.js's internal
      // `local_files_only` wording. The raw reason still reaches the packaged app's log via stderr (the
      // parent pipes this to mainLog.warn — see whisper-import.ts's ensureHost).
      console.error('[whisper-asr-host] model load failed:', e instanceof Error ? e.message : String(e))
      throw new Error('Could not load the transcription files. Check your connection and try again.')
    })
    .finally(() => {
      loadingAsr = null
    })
  return loadingAsr
}

export async function decodeWhisperWithVocabulary(
  model: any,
  samples: Float32Array,
  options: { language?: string; task?: string; vocabulary?: readonly string[] } = {}
): Promise<string> {
  const vocab = Array.isArray(options.vocabulary)
    ? options.vocabulary.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : []
  const prompt = vocab.length > 0 ? buildWhisperInitialPrompt(vocab) : ''
  const built = prompt
    ? buildWhisperDecoderInputIds(model, prompt, options.language, options.task ?? 'transcribe')
    : null
  const opts: Record<string, unknown> = { return_timestamps: false }
  if (built) {
    opts.decoder_input_ids = built.ids
  } else {
    if (options.language) opts.language = options.language
    if (options.task) opts.task = options.task
  }
  const out: any = await model(samples, opts)
  let text = (Array.isArray(out) ? out.map((o: any) => o.text).join(' ') : out?.text || '').trim()
  if (built) text = stripWhisperPromptPrefix(text, built.promptText)
  if (text && vocab.length > 0 && isFaintAudioHallucination(text, chunkRms(samples), vocab)) text = ''
  return text
}

async function transcribe(
  pcm: ArrayBuffer,
  language?: string,
  task?: string,
  vocabulary?: readonly string[]
): Promise<string> {
  const model = await ensureAsr()
  const samples = new Float32Array(pcm)
  return decodeWhisperWithVocabulary(model, samples, { language, task, vocabulary })
}

// process.parentPort only exists inside an Electron utilityProcess — everywhere else (a stray node
// invocation, a test import) this module must be inert rather than crash.
const port: any = (process as any).parentPort
if (port) {
  port.on('message', (event: any) => {
    const msg = event?.data ?? event
    if (!msg || typeof msg !== 'object') return
    if (msg.type === 'init') {
      modelsPath = typeof msg.modelsPath === 'string' ? msg.modelsPath : null
      // MQA-247: a SECOND root — the per-user profile the high tier is fetched into. The packaged
      // resources directory can never hold it (1.61 GB would put the installer over GitHub's 2 GiB
      // per-asset limit), so without this the probe can only ever find the bundled floor.
      fetchedModelsPath = typeof msg.fetchedModelsPath === 'string' ? msg.fetchedModelsPath : null
      allowHighMemoryTier = msg.allowHighMemoryTier === true
      // MQA-246: say WHICH tier resolved, and whether that is a degradation.
      const readyTier = resolveTier(modelsPath)
      port.postMessage({ type: 'ready', tier: readyTier.id, degraded: readyTier.id !== MODEL_TIERS[0].id })
      return
    }
    if (msg.type === 'transcribe') {
      const { id, pcm, language, task, vocabulary } = msg
      transcribe(pcm, language, task, vocabulary)
        .then((text) => port.postMessage({ type: 'result', id, text }))
        .catch((e: unknown) =>
          port.postMessage({ type: 'error', id, message: e instanceof Error ? e.message : String(e) })
        )
    }
  })
  port.start?.()
}
