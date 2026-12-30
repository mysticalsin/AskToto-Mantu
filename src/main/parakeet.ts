/**
 * Main-process Parakeet facade. Native sherpa/ONNX work is isolated in
 * parakeet-asr-host.ts so model construction and decode cannot stall Electron's
 * main loop or collide with another native ONNX runtime on Windows.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { stat } from 'node:fs/promises'
import { cpus, totalmem } from 'node:os'
import { join } from 'node:path'
import { app, utilityProcess, type UtilityProcess } from 'electron'
import { timedDecode } from './speech-behind'
import { mainLog } from './logger'
import { endHelper } from './end-helper'
import { ParakeetCancelledError } from './parakeet-cancelled'
import { parakeetHeld } from './parakeet-hold'
import { SILENCE_RMS_THRESHOLD } from './silence-gate'
import { resolveFrenchLanguageHint } from '../shared/asr-decode-bias'
import { currentAsrLanguagePin, peekAsrVocabulary, readAsrVocabularyForDecode } from './asr-vocabulary-snapshot'
import { cohereIsoLanguageCode } from '../shared/cohere-device-tier'
import { computeLowResourceProfile, marketedRamGB } from '../shared/device-budget'
import { assertPackagedParakeetRuntime } from './features/components/speech-pack/package-runtime-state'
import type { CohereSherpaModelFiles, WhisperSherpaModelFiles } from './parakeet-decode-config'
import type { TinyAsrModelFiles } from '../shared/tinyasr-packs'
import type { TinyAsrSpeech } from './tiny-asr-host-engine'
import {
  ASR_ASSETS_MISSING,
  PARAKEET_MODEL_NAME,
  ensureParakeetAssets,
  parakeetFilesReady,
  parakeetModelMetadataReady,
  resolveParakeetDir
} from './asr-bundled-ensure'
export { carefulFrenchRequest, importParakeetLanguage, majorityTranscriptLanguage } from './french-decode-hint'

const SAMPLE_RATE = 16_000
const MAX_SAMPLES = SAMPLE_RATE * 30
const SILENCE_WINDOW_SAMPLES = Math.max(1, Math.round(SAMPLE_RATE * 0.1))
// The child serializes decode, so bound audio admitted across both its message queue and the parent.
// Two worst-case windows leave one queued behind one active without allowing an unbounded PCM backlog.
const MAX_QUEUED_PCM_BYTES = MAX_SAMPLES * Float32Array.BYTES_PER_ELEMENT * 2
/** Live windows cannot spend this. One dictation of a full 30s window still fits while they are full. */
const DICTATION_RESERVE_BYTES = MAX_SAMPLES * Float32Array.BYTES_PER_ELEMENT
const MAX_PENDING_REQUESTS = 16
const DEFAULT_REQUEST_TIMEOUT_MS = 120_000
export const PARAKEET_IDLE_UNLOAD_MS = 90_000

/** Adaptive idle unload for the Parakeet/Sherpa utility process: 15s on <=4 GB / <=2-core hosts, 90s otherwise. */
export function parakeetIdleUnloadMs(
  cpuCount = cpus().length,
  totalRamBytes = totalmem(),
  platform = process.platform
): number {
  const hw = computeLowResourceProfile(cpuCount, marketedRamGB(totalRamBytes), platform)
  return Math.min(PARAKEET_IDLE_UNLOAD_MS, hw.parakeetHelperIdleMs)
}

interface ModelFiles {
  encoder: string
  decoder: string
  joiner: string
  tokens: string
}

export interface WhisperSherpaFiles {
  encoder: string
  decoder: string
  tokens: string
}

export interface CohereSherpaFiles {
  encoder: string
  decoder: string
  tokens: string
}

type AnyHostFiles = ModelFiles | WhisperSherpaModelFiles | CohereSherpaModelFiles | TinyAsrModelFiles

function isWhisperHostFiles(files: AnyHostFiles): files is WhisperSherpaModelFiles {
  return 'kind' in files && files.kind === 'whisper'
}

function isCohereHostFiles(files: AnyHostFiles): files is CohereSherpaModelFiles {
  return 'kind' in files && files.kind === 'cohere'
}

function hostModelKey(files: AnyHostFiles, language?: string): string {
  if (isWhisperHostFiles(files)) return `whisper:${files.encoder}:${files.decoder}:${files.tokens}`
  if (isCohereHostFiles(files)) {
    const isoLang = cohereIsoLanguageCode(language ?? files.language)
    return `cohere:${files.encoder}:${files.decoder}:${files.tokens}:${isoLang}`
  }
  // One key for every language: the helper keeps the language files it has loaded.
  if ('kind' in files && files.kind === 'tinyasr') return 'tinyasr'
  return 'parakeet'
}

interface HostResponse {
  type?: string
  id?: string
  text?: string
  embedding?: ArrayBuffer
  message?: string
}

interface PendingRequest {
  resolve: (response: HostResponse) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

interface HostGeneration {
  number: number
  child: UtilityProcess
  state: 'active' | 'releasing'
  modelKey: string | null
  pending: Map<string, PendingRequest>
  termination: Promise<void> | null
  resolveTermination: (() => void) | null
  rejectTermination: ((error: Error) => void) | null
  cancelForcedEnd: (() => void) | null
  idleTimer: NodeJS.Timeout | null
}

/** A bounded-capacity rejection. Callers may retry the same immutable audio window later. */
export class ParakeetBusyError extends Error {
  readonly code = 'PARAKEET_BUSY'

  constructor() {
    super('Parakeet is busy; retry this audio window.')
    this.name = 'ParakeetBusyError'
  }
}

let current: HostGeneration | null = null
let releaseGate: Promise<void> | null = null
let nextGeneration = 1
let nextRequest = 1
let admittedPcmBytes = 0
let admittedRequests = 0
let dictationReserveBytes = 0
let operationRevision = 0
const priorityScope = new AsyncLocalStorage<'dictation' | 'live'>()

function modelDir(): Promise<string> {
  return resolveParakeetDir()
}

function modelFiles(dir: string): ModelFiles {
  return {
    encoder: join(dir, 'encoder.int8.onnx'),
    decoder: join(dir, 'decoder.int8.onnx'),
    joiner: join(dir, 'joiner.int8.onnx'),
    tokens: join(dir, 'tokens.txt')
  }
}

function assertCurrentOperation(revision: number): void {
  if (revision !== operationRevision) throw new ParakeetCancelledError()
}

async function admitted<T>(
  bytes: number,
  run: (revision: number) => Promise<T>,
  priority: 'dictation' | 'live' = 'live'
): Promise<T> {
  if (admittedRequests >= MAX_PENDING_REQUESTS) throw new ParakeetBusyError()
  const sharedFits = admittedPcmBytes + bytes <= MAX_QUEUED_PCM_BYTES
  const useReserve = !sharedFits && priority === 'dictation'
  if (useReserve && dictationReserveBytes + bytes > DICTATION_RESERVE_BYTES) throw new ParakeetBusyError()
  if (!sharedFits && !useReserve) throw new ParakeetBusyError()
  const revision = operationRevision
  if (current) clearIdleTimer(current)
  admittedRequests++
  if (useReserve) dictationReserveBytes += bytes
  else admittedPcmBytes += bytes
  try {
    return await priorityScope.run(priority, () => run(revision))
  } finally {
    if (useReserve) dictationReserveBytes -= bytes
    else admittedPcmBytes -= bytes
    admittedRequests--
    if (admittedRequests === 0 && current?.state === 'active' && current.pending.size === 0) {
      armIdleTimer(current)
    }
  }
}

function clearIdleTimer(generation: HostGeneration): void {
  if (!generation.idleTimer) return
  clearTimeout(generation.idleTimer)
  generation.idleTimer = null
}

function armIdleTimer(generation: HostGeneration): void {
  clearIdleTimer(generation)
  if (generation.state !== 'active' || generation.pending.size > 0 || admittedRequests > 0 || current !== generation) {
    return
  }
  const timer = setTimeout(() => {
    generation.idleTimer = null
    if (
      generation.state !== 'active' ||
      generation.pending.size > 0 ||
      admittedRequests > 0 ||
      current !== generation
    ) {
      return
    }
    // Held: stay loaded. Listen stop releases the helper, and the next request arms this timer again.
    if (parakeetHeld()) return
    void terminateGeneration(generation, new Error('Parakeet idle timeout.')).catch((error) => {
      mainLog.warn('[parakeet] idle helper did not exit:', asError(error).message)
    })
  }, parakeetIdleUnloadMs())
  timer.unref?.()
  generation.idleTimer = timer
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}

function failPending(generation: HostGeneration, error: Error): void {
  for (const pending of generation.pending.values()) {
    clearTimeout(pending.timer)
    pending.reject(error)
  }
  generation.pending.clear()
}

function finishTermination(generation: HostGeneration): void {
  clearIdleTimer(generation)
  generation.cancelForcedEnd?.()
  generation.cancelForcedEnd = null
  if (current === generation) current = null
  if (releaseGate === generation.termination) releaseGate = null
  generation.resolveTermination?.()
  generation.resolveTermination = null
  generation.rejectTermination = null
}

function handleExit(generation: HostGeneration, code: number | null): void {
  clearIdleTimer(generation)
  if (generation.state === 'active') {
    failPending(generation, new Error(`The Parakeet helper exited unexpectedly (code ${code ?? 'unknown'}).`))
    if (current === generation) current = null
    return
  }
  finishTermination(generation)
}

function spawnGeneration(): HostGeneration {
  const number = nextGeneration++
  const child = utilityProcess.fork(join(__dirname, 'parakeet-asr-host.js'), [], {
    serviceName: `metis-parakeet-asr-${number}`,
    stdio: 'pipe'
  })
  const generation: HostGeneration = {
    number,
    child,
    state: 'active',
    modelKey: null,
    pending: new Map(),
    termination: null,
    resolveTermination: null,
    rejectTermination: null,
    cancelForcedEnd: null,
    idleTimer: null
  }
  child.stderr?.on('data', (chunk: Buffer) => mainLog.warn('[parakeet-host]', chunk.toString('utf8').trim()))
  child.stdout?.on('data', () => {})
  child.on('message', (message: unknown) => {
    const response = message as HostResponse
    if ((response?.type !== 'result' && response?.type !== 'error') || typeof response.id !== 'string') return
    const pending = generation.pending.get(response.id)
    if (!pending) return
    generation.pending.delete(response.id)
    clearTimeout(pending.timer)
    if (response.type === 'result') pending.resolve(response)
    else pending.reject(new Error(response.message || 'Parakeet processing failed.'))
    if (generation.pending.size === 0 && admittedRequests === 0) armIdleTimer(generation)
  })
  child.on('exit', (code) => handleExit(generation, code))
  current = generation
  return generation
}

async function activeGeneration(
  prepareBeforeSpawn: (() => Promise<void>) | undefined,
  revision: number
): Promise<HostGeneration> {
  for (;;) {
    assertCurrentOperation(revision)
    // The caller's audio waits here while the old helper ends. One that never confirms is left behind.
    const gate = releaseGate
    if (gate) await gate.catch(() => {})
    assertCurrentOperation(revision)
    // Read through a function so TypeScript does not incorrectly preserve its pre-await narrowing of
    // mutable process state.
    const currentBeforePrepare = (() => current)()
    if (currentBeforePrepare?.state === 'active') return currentBeforePrepare
    // If a previous helper was exiting, re-resolve the current lean selection after its exit and
    // before creating a replacement. No helper starts while fresh path admission is pending.
    await prepareBeforeSpawn?.()
    assertCurrentOperation(revision)
    if (releaseGate) continue
    const currentAfterPrepare = (() => current)()
    if (currentAfterPrepare?.state === 'active') return currentAfterPrepare
    assertCurrentOperation(revision)
    return spawnGeneration()
  }
}

function terminateGeneration(generation: HostGeneration, pendingError: Error): Promise<void> {
  clearIdleTimer(generation)
  if (generation.termination) return generation.termination
  generation.state = 'releasing'
  failPending(generation, pendingError)
  generation.termination = new Promise<void>((resolve, reject) => {
    generation.resolveTermination = resolve
    generation.rejectTermination = reject
  })
  generation.termination.catch(() => {})
  releaseGate = generation.termination
  generation.cancelForcedEnd = endHelper(generation.child, 'parakeet', (gone) => {
    if (gone) return finishTermination(generation)
    if (current === generation) current = null
    if (releaseGate === generation.termination) releaseGate = null
    generation.rejectTermination?.(new Error('Could not confirm that the Parakeet helper exited.'))
    generation.resolveTermination = null
    generation.rejectTermination = null
  })
  return generation.termination
}

async function requestHost(
  request:
    | { type: 'probe' }
    | { type: 'speaker-warmup'; model: string }
    | { type: 'speaker-embed'; model: string; pcm: ArrayBuffer }
    | { type: 'warmup'; files: AnyHostFiles; vocabulary?: string[]; language?: string; speech?: TinyAsrSpeech }
    | {
        type: 'transcribe'
        files: AnyHostFiles
        pcm: ArrayBuffer
        vocabulary?: string[]
        language?: string
        speech?: TinyAsrSpeech
      },
  revision = operationRevision
): Promise<HostResponse> {
  assertCurrentOperation(revision)
  let requestForHost = request
  const isAux = request.type === 'probe' || request.type === 'speaker-warmup' || request.type === 'speaker-embed'
  // Only Parakeet's files are resolved by this module; every other model brings its own.
  const isCustomSherpa = !isAux && 'kind' in request.files
  const desiredKey = isAux ? null : hostModelKey(request.files, request.language)
  // Switching between Parakeet, Sherpa Whisper, and Cohere Transcribe (or Cohere language, since
  // sherpa-onnx-node cannot free a native OfflineRecognizer arena in-process) recycles the helper so
  // only one large native recognizer is ever resident in memory and the OS reclaims the old arena.
  if (desiredKey && current?.state === 'active' && current.modelKey !== null && current.modelKey !== desiredKey) {
    await terminateGeneration(current, new Error('Switching ASR model in helper.')).catch(() => {})
    assertCurrentOperation(revision)
  }
  const prepareBeforeSpawn =
    isAux || isCustomSherpa
      ? undefined
      : async (): Promise<void> => {
          const dir = await modelDir()
          assertCurrentOperation(revision)
          if (request.type === 'warmup' || request.type === 'transcribe') {
            requestForHost = { ...request, files: modelFiles(dir) }
          }
        }
  let generation = await activeGeneration(prepareBeforeSpawn, revision)
  assertCurrentOperation(revision)
  // activeGeneration crosses an async boundary. A release can begin or another caller can claim
  // the helper for a different model before this continuation resumes; never enqueue into a dying
  // or mismatched generation.
  while (
    generation.state !== 'active' ||
    (desiredKey !== null && generation.modelKey !== null && generation.modelKey !== desiredKey)
  ) {
    if (
      generation.state === 'active' &&
      desiredKey !== null &&
      generation.modelKey !== null &&
      generation.modelKey !== desiredKey
    ) {
      await terminateGeneration(generation, new Error('Switching ASR model in helper.')).catch(() => {})
      assertCurrentOperation(revision)
    }
    generation = await activeGeneration(prepareBeforeSpawn, revision)
    assertCurrentOperation(revision)
  }
  if (desiredKey && generation.modelKey === null) generation.modelKey = desiredKey
  if (generation.pending.size >= MAX_PENDING_REQUESTS) throw new ParakeetBusyError()
  clearIdleTimer(generation)
  const id = `g${generation.number}:r${nextRequest++}`
  return new Promise<HostResponse>((resolve, reject) => {
    const timer = setTimeout(() => {
      generation.pending.delete(id)
      const error = new Error(`Parakeet ${requestForHost.type} timed out.`)
      reject(error)
      void terminateGeneration(generation, error).catch((terminationError) => {
        mainLog.error('[parakeet] timed-out helper did not exit:', asError(terminationError).message)
      })
    }, DEFAULT_REQUEST_TIMEOUT_MS)
    generation.pending.set(id, { resolve, reject, timer })
    try {
      const priority = priorityScope.getStore()
      generation.child.postMessage({
        ...requestForHost,
        id,
        ...(priority === 'dictation' ? { priority: 'dictation' } : {})
      })
    } catch (error) {
      generation.pending.delete(id)
      clearTimeout(timer)
      const failure = asError(error)
      reject(failure)
      void terminateGeneration(generation, failure).catch((terminationError) => {
        mainLog.error('[parakeet] failed helper did not exit:', asError(terminationError).message)
      })
    }
  })
}

/** True when all model files are present and are real weights, not an HTML error page. */
export async function parakeetModelReady(): Promise<boolean> {
  try {
    await assertPackagedParakeetRuntime()
  } catch {
    return false
  }
  return parakeetModelMetadataReady()
}

let lastHostFault: string | null = null

/**
 * The last sherpa helper fault recorded by an explicit probe. Reading it never forks a helper.
 * Idle status uses this so opening Audio cannot load the unpacked sherpa runtime.
 */
export function peekParakeetHostFault(): string | null {
  return lastHostFault
}

/** Probe native addon availability in the helper without constructing model weights. */
export async function parakeetAddonError(): Promise<string | null> {
  try {
    await admitted(0, async (revision) => {
      await assertPackagedParakeetRuntime()
      assertCurrentOperation(revision)
      await requestHost({ type: 'probe' }, revision)
    })
    lastHostFault = null
    return null
  } catch (error) {
    lastHostFault = asError(error).message
    return lastHostFault
  }
}

/** Ensure model assets and prewarm genuine weights in the isolated helper. */
export async function ensureParakeetModel(onProgress?: (pct: number) => void): Promise<void> {
  return admitted(0, async (revision) => {
    await assertPackagedParakeetRuntime()
    assertCurrentOperation(revision)
    const initialDir = await modelDir()
    assertCurrentOperation(revision)
    const initiallyReady = await parakeetFilesReady(initialDir)
    assertCurrentOperation(revision)
    if (!initiallyReady) {
      await ensureParakeetAssets(onProgress)
      assertCurrentOperation(revision)
    }
    const dir = await modelDir()
    assertCurrentOperation(revision)
    const ready = await parakeetFilesReady(dir)
    assertCurrentOperation(revision)
    if (!ready) throw new Error(ASR_ASSETS_MISSING)
    const files = modelFiles(dir)
    // Unit tests use tiny placeholder ONNX files. Never pass them into Ort, which
    // treats malformed protobufs as a process-fatal error in some builds.
    try {
      const encoderInfo = await stat(files.encoder)
      assertCurrentOperation(revision)
      if (encoderInfo.size > 1_024) {
        // Same terms the next window decodes, so the helper loads the biased recognizer once.
        const vocabulary = await readAsrVocabularyForDecode()
        assertCurrentOperation(revision)
        await requestHost({ type: 'warmup', files, ...(vocabulary.length > 0 ? { vocabulary } : {}) }, revision)
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  })
}

function windowFrenchHint(pinned: string | undefined): 'fr' | null {
  if (typeof pinned === 'string' && pinned.trim()) {
    return resolveFrenchLanguageHint({ session: pinned, detected: pinned })
  }
  let osLocale: string | null = null
  try {
    osLocale = typeof app.getLocale === 'function' ? app.getLocale() : null
  } catch {
    osLocale = null
  }
  return resolveFrenchLanguageHint({ session: currentAsrLanguagePin(), osLocale })
}

/**
 * Single-pass PCM validator and 100 ms RMS silence detector.
 * Throws if any sample is non-finite (even after an audible window). Returns true when every
 * 100 ms window is below SILENCE_RMS_THRESHOLD. Empty chunks return false to keep their admission path.
 */
function validatePcmAndCheckSilent(samples: Float32Array, label: string): boolean {
  if (!(samples instanceof Float32Array)) throw new Error(`${label} PCM must be Float32 samples.`)
  if (samples.length > MAX_SAMPLES) throw new Error(`${label} PCM is too large.`)
  if (samples.length === 0) return false
  let silent = true
  for (let start = 0; start < samples.length; start += SILENCE_WINDOW_SAMPLES) {
    const end = Math.min(samples.length, start + SILENCE_WINDOW_SAMPLES)
    let sumSq = 0
    for (let i = start; i < end; i += 1) {
      const sample = samples[i]
      if (!Number.isFinite(sample)) throw new Error(`${label} PCM samples must be finite.`)
      if (silent) sumSq += sample * sample
    }
    if (silent && !(Math.sqrt(sumSq / (end - start)) < SILENCE_RMS_THRESHOLD)) {
      silent = false
    }
  }
  return silent
}

/** Transcribe one mono 16kHz Float32 PCM window. Empty text means genuine silence. */
export async function parakeetTranscribe(
  samples: Float32Array,
  options?: { vocabulary?: readonly string[]; priority?: 'dictation' | 'live'; language?: string }
): Promise<string> {
  // Validation and bounded reservation precede authority so the caller cannot mutate an awaited view.
  // Malformed/busy inputs take precedence over a simultaneous runtime refusal; valid work still gates host use.
  // A chunk with no speech-level window cannot yield text; skip the host round trip. An empty chunk keeps
  // its normal admission path.
  if (validatePcmAndCheckSilent(samples, 'Parakeet')) return ''
  // The caller still owns this view and may detach or resize its buffer while decode is pending.
  // Capture the admitted amount once; accounting must never reread mutable caller-owned metadata.
  const admittedBytes = samples.byteLength
  const priority = options?.priority === 'dictation' ? 'dictation' : 'live'
  return timedDecode(priority, admittedBytes / 4, () =>
    admitted(
      admittedBytes,
      async (revision) => {
        // Reserve first, then clone. Rejected callers never allocate a second PCM buffer and are never
        // parked in an await queue that would retain their original audio indefinitely.
        const pcm = new Float32Array(samples).buffer
        await assertPackagedParakeetRuntime()
        assertCurrentOperation(revision)
        const dir = await modelDir()
        assertCurrentOperation(revision)
        const files = modelFiles(dir)
        const peeked = peekAsrVocabulary(options?.vocabulary)
        const vocabulary = peeked !== null ? peeked : await readAsrVocabularyForDecode(options?.vocabulary)
        assertCurrentOperation(revision)
        const language = windowFrenchHint(options?.language)
        const response = await requestHost(
          {
            type: 'transcribe',
            files,
            pcm,
            ...(vocabulary.length > 0 ? { vocabulary } : {}),
            ...(language ? { language } : {})
          },
          revision
        )
        return String(response.text ?? '').trim()
      },
      priority
    )
  )
}

function warmSherpa(
  kind: 'whisper' | 'cohere',
  files: WhisperSherpaFiles | CohereSherpaFiles,
  language?: string
): Promise<string> {
  return admitted(0, async (revision) => {
    await assertPackagedParakeetRuntime()
    assertCurrentOperation(revision)
    await requestHost(
      {
        type: 'warmup',
        files: { kind, encoder: files.encoder, decoder: files.decoder, tokens: files.tokens },
        ...(language?.trim() ? { language } : {})
      },
      revision
    )
    return ''
  })
}

function cohereSessionLanguage(requested?: string): string {
  let osLocale: string | null = null
  try {
    osLocale = typeof app.getLocale === 'function' ? app.getLocale() : null
  } catch {
    osLocale = null
  }
  return cohereIsoLanguageCode(requested, currentAsrLanguagePin() ?? osLocale)
}

/** Transcribe one mono 16kHz Float32 PCM window using a verified sherpa-onnx Whisper model in the isolated helper. */
export async function whisperSherpaTranscribe(
  samples: Float32Array,
  files: WhisperSherpaFiles,
  options?: { language?: string; vocabulary?: readonly string[]; priority?: 'dictation' | 'live' }
): Promise<string> {
  // An empty window asks only for the model to be in memory, ahead of the first words.
  if (samples.length === 0) return warmSherpa('whisper', files, options?.language)
  if (validatePcmAndCheckSilent(samples, 'Whisper')) return ''
  const admittedBytes = samples.byteLength
  const priority = options?.priority === 'dictation' ? 'dictation' : 'live'
  return timedDecode(priority, admittedBytes / 4, () =>
    admitted(
      admittedBytes,
      async (revision) => {
        const pcm = new Float32Array(samples).buffer
        await assertPackagedParakeetRuntime()
        assertCurrentOperation(revision)
        const peeked = peekAsrVocabulary(options?.vocabulary)
        const vocabulary = peeked !== null ? peeked : await readAsrVocabularyForDecode(options?.vocabulary)
        assertCurrentOperation(revision)
        const language = typeof options?.language === 'string' && options.language.trim() ? options.language : undefined
        const response = await requestHost(
          {
            type: 'transcribe',
            files: { kind: 'whisper', encoder: files.encoder, decoder: files.decoder, tokens: files.tokens },
            pcm,
            ...(vocabulary.length > 0 ? { vocabulary } : {}),
            ...(language ? { language } : {})
          },
          revision
        )
        return String(response.text ?? '').trim()
      },
      priority
    )
  )
}

/** Transcribe one mono 16kHz Float32 PCM window using a verified sherpa-onnx Cohere Transcribe 2 model. */
export async function cohereSherpaTranscribe(
  samples: Float32Array,
  files: CohereSherpaFiles,
  options?: { language?: string; vocabulary?: readonly string[]; priority?: 'dictation' | 'live' }
): Promise<string> {
  // The same language as the first window will ask for, or the helper would load the model twice.
  if (samples.length === 0) return warmSherpa('cohere', files, cohereSessionLanguage(options?.language))
  if (validatePcmAndCheckSilent(samples, 'Cohere')) return ''
  const admittedBytes = samples.byteLength
  const priority = options?.priority === 'dictation' ? 'dictation' : 'live'
  return timedDecode(priority, admittedBytes / 4, () =>
    admitted(
      admittedBytes,
      async (revision) => {
        const pcm = new Float32Array(samples).buffer
        await assertPackagedParakeetRuntime()
        assertCurrentOperation(revision)
        const peeked = peekAsrVocabulary(options?.vocabulary)
        const vocabulary = peeked !== null ? peeked : await readAsrVocabularyForDecode(options?.vocabulary)
        assertCurrentOperation(revision)
        const language = cohereSessionLanguage(options?.language)
        const response = await requestHost(
          {
            type: 'transcribe',
            files: { kind: 'cohere', encoder: files.encoder, decoder: files.decoder, tokens: files.tokens },
            pcm,
            ...(vocabulary.length > 0 ? { vocabulary } : {}),
            language
          },
          revision
        )
        return String(response.text ?? '').trim()
      },
      priority
    )
  )
}

/**
 * Transcribe one mono 16kHz Float32 PCM window with TinyASR in the same helper. It has its own addon, so the sherpa
 * runtime is not asked for. An empty window loads the files ahead of the first words.
 */
export async function tinyAsrHostTranscribe(
  samples: Float32Array,
  files: TinyAsrModelFiles,
  speech: TinyAsrSpeech,
  options?: { vocabulary?: readonly string[]; priority?: 'dictation' | 'live' }
): Promise<string> {
  if (samples.length === 0) {
    return admitted(0, async (revision) => {
      await requestHost({ type: 'warmup', files, speech }, revision)
      return ''
    })
  }
  if (validatePcmAndCheckSilent(samples, 'TinyASR')) return ''
  const admittedBytes = samples.byteLength
  const priority = options?.priority === 'dictation' ? 'dictation' : 'live'
  return timedDecode(priority, admittedBytes / 4, () =>
    admitted(
      admittedBytes,
      async (revision) => {
        const pcm = new Float32Array(samples).buffer
        const peeked = peekAsrVocabulary(options?.vocabulary)
        const vocabulary = peeked !== null ? peeked : await readAsrVocabularyForDecode(options?.vocabulary)
        assertCurrentOperation(revision)
        const response = await requestHost(
          { type: 'transcribe', files, pcm, speech, ...(vocabulary.length > 0 ? { vocabulary } : {}) },
          revision
        )
        return String(response.text ?? '').trim()
      },
      priority
    )
  )
}

/** End the exact helper generation. Rejects when its exit could not be confirmed; the next request still works. */
export async function parakeetRelease(): Promise<void> {
  operationRevision += 1
  if (releaseGate) return releaseGate
  if (!current) return
  return terminateGeneration(current, new ParakeetCancelledError())
}

/** Release the Parakeet helper immediately if it is idle (no active/queued requests) to reclaim ONNX arena RAM. */
export async function parakeetReleaseIfIdle(): Promise<void> {
  // A meeting holds the helper: the next window would reload it straight away, inside its decode budget.
  if (releaseGate || parakeetHeld()) return
  if (!current || current.state !== 'active' || current.pending.size > 0 || admittedRequests > 0) return
  await terminateGeneration(current, new Error('Parakeet released while idle to reclaim memory.'))
}

/** Quit-time teardown only: kill the live helper outright, skipping parakeetRelease's exit
 *  bookkeeping (nothing else needs that state once the app is exiting). Signal-only,
 *  never waits; safe when idle. */
export function killParakeetHostForQuit(): void {
  operationRevision += 1
  if (current) clearIdleTimer(current)
  try {
    current?.child.kill()
  } catch (error) {
    mainLog.warn('[parakeet] quit-time kill failed:', asError(error).message)
  }
}

/** Delegate for lean packages to run CAM++ speaker embeddings inside the isolated sherpa-onnx ASR host. */
export const parakeetSpeakerEmbeddingDelegate = {
  warmup: async (model: string): Promise<void> => {
    await assertPackagedParakeetRuntime()
    await requestHost({ type: 'speaker-warmup', model })
  },
  embed: async (model: string, pcm: ArrayBuffer): Promise<ArrayBuffer> => {
    await assertPackagedParakeetRuntime()
    const response = await requestHost({ type: 'speaker-embed', model, pcm })
    if (!(response.embedding instanceof ArrayBuffer)) {
      throw new Error('Speaker helper returned no embedding.')
    }
    return response.embedding
  }
}

export { PARAKEET_MODEL_NAME }
