/** Main-process facade for the isolated native speaker-embedding helper. */

import { join } from 'node:path'
import { utilityProcess, type UtilityProcess } from 'electron'
import { mainLog } from './logger'
import { assertLegacyRuntimeClosure } from './features/components/speech-pack/package-runtime-state'
import {
  SPEAKER_DIARIZE_MAX_SAMPLES,
  SPEAKER_EMBEDDING_DIMENSIONS,
  SPEAKER_MAX_SAMPLES,
  type SpeakerDiarizedSegmentPayload,
  type SpeakerEmbeddingHostRequest,
  type SpeakerEmbeddingHostResponse,
  type SpeakerEmbeddingOwner
} from './speaker-embedding-protocol'

const MAX_QUEUED_PCM_BYTES = SPEAKER_MAX_SAMPLES * Float32Array.BYTES_PER_ELEMENT * 2
const MAX_PENDING_REQUESTS = 16
const REQUEST_TIMEOUT_MS = 15_000
/** A helper that has not answered yet is still loading its model, often while the local LLM loads too (Mantu laptop,
 *  2026-11-18: five first embeds timed out together at 15 s). Its requests get this budget instead. */
const COLD_START_TIMEOUT_MS = 60_000
const DIARIZE_TIMEOUT_MS = 120_000
const EXIT_TIMEOUT_MS = 5_000

interface PendingRequest {
  resolve(response: SpeakerEmbeddingHostResponse): void
  reject(error: Error): void
  timer: NodeJS.Timeout
}

interface AdmittedWork {
  done: Promise<void>
  finish(): void
}

interface Generation {
  number: number
  child: UtilityProcess
  state: 'active' | 'releasing' | 'blocked'
  pending: Map<string, PendingRequest>
  termination: Promise<void> | null
  resolveTermination: (() => void) | null
  rejectTermination: ((error: Error) => void) | null
  exitTimer: NodeJS.Timeout | null
  /** True once the helper has answered any request: its model is loaded. */
  warm: boolean
}

export class SpeakerEmbeddingBusyError extends Error {
  readonly code = 'SPEAKER_EMBEDDING_BUSY'
  constructor() {
    super('Speaker embedding is busy; retry this audio window.')
    this.name = 'SpeakerEmbeddingBusyError'
  }
}

let current: Generation | null = null
let releaseGate: Promise<void> | null = null
let blockedRelease: { generation: Generation; error: Error } | null = null
let generationNumber = 1
let requestNumber = 1
let admittedPcmBytes = 0
let admittedRequests = 0
const ownerEpoch: Record<SpeakerEmbeddingOwner, number> = { live: 0, import: 0 }
const ownerAdmissionVersion: Record<SpeakerEmbeddingOwner, number> = { live: 0, import: 0 }
const admittedWorkByOwner: Record<SpeakerEmbeddingOwner, Set<AdmittedWork>> = {
  live: new Set(),
  import: new Set()
}

/** True only when the OS confirms no process has this pid (ESRCH); an unknown pid or a permission
 *  error is not proof. */
function processGone(pid: number | undefined): boolean {
  if (typeof pid !== 'number') return false
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === 'ESRCH'
  }
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}

function failPending(generation: Generation, error: Error): void {
  for (const pending of generation.pending.values()) {
    clearTimeout(pending.timer)
    pending.reject(error)
  }
  generation.pending.clear()
}

function finishTermination(generation: Generation): void {
  if (generation.exitTimer) clearTimeout(generation.exitTimer)
  generation.exitTimer = null
  if (current === generation) current = null
  if (releaseGate === generation.termination) releaseGate = null
  if (blockedRelease?.generation === generation) blockedRelease = null
  generation.resolveTermination?.()
  generation.resolveTermination = null
  generation.rejectTermination = null
}

function handleExit(generation: Generation, code: number | null): void {
  if (generation.state === 'active') {
    failPending(generation, new Error(`The speaker embedding helper exited unexpectedly (code ${code ?? 'unknown'}).`))
    if (current === generation) current = null
    return
  }
  finishTermination(generation)
}

function spawnGeneration(): Generation {
  const number = generationNumber++
  const child = utilityProcess.fork(join(__dirname, 'speaker-embedding-host.js'), [], {
    serviceName: `metis-speaker-embedding-${number}`,
    stdio: 'pipe'
  })
  const generation: Generation = {
    number,
    child,
    state: 'active',
    pending: new Map(),
    termination: null,
    resolveTermination: null,
    rejectTermination: null,
    exitTimer: null,
    warm: false
  }
  child.stderr?.on('data', (chunk: Buffer) => mainLog.warn('[speaker-embedding-host]', chunk.toString('utf8').trim()))
  child.stdout?.on('data', () => {})
  child.on('message', (raw: unknown) => {
    const response = raw as SpeakerEmbeddingHostResponse
    if ((response?.type !== 'result' && response?.type !== 'error') || typeof response.id !== 'string') return
    generation.warm = true
    const pending = generation.pending.get(response.id)
    if (!pending) return
    generation.pending.delete(response.id)
    clearTimeout(pending.timer)
    if (response.type === 'result') pending.resolve(response)
    else pending.reject(new Error(response.message || 'Speaker embedding failed.'))
  })
  child.on('exit', (code) => handleExit(generation, code))
  current = generation
  return generation
}

function terminateGeneration(generation: Generation, error: Error): Promise<void> {
  if (generation.termination) return generation.termination
  generation.state = 'releasing'
  failPending(generation, error)
  generation.termination = new Promise<void>((resolve, reject) => {
    generation.resolveTermination = resolve
    generation.rejectTermination = reject
  })
  releaseGate = generation.termination
  generation.exitTimer = setTimeout(() => {
    if (generation.state !== 'releasing') return
    // The exit event can be missed; when the OS confirms the process is gone there is nothing left to overlap with.
    if (processGone(generation.child.pid)) return finishTermination(generation)
    generation.state = 'blocked'
    const failure = new Error(
      'Could not confirm that the speaker embedding helper exited; restart is blocked to prevent overlapping native extractors.'
    )
    blockedRelease = { generation, error: failure }
    if (releaseGate === generation.termination) releaseGate = null
    generation.rejectTermination?.(failure)
    generation.resolveTermination = null
    generation.rejectTermination = null
  }, EXIT_TIMEOUT_MS)
  try {
    generation.child.kill()
  } catch (killError) {
    mainLog.warn('[speaker-embedding] helper termination request failed:', asError(killError).message)
  }
  return generation.termination
}

async function requestHost(
  request:
    | Omit<Extract<SpeakerEmbeddingHostRequest, { type: 'warmup' }>, 'id'>
    | Omit<Extract<SpeakerEmbeddingHostRequest, { type: 'embed' }>, 'id'>
    | Omit<Extract<SpeakerEmbeddingHostRequest, { type: 'diarize' }>, 'id'>,
  owner: SpeakerEmbeddingOwner,
  admittedEpoch: number
): Promise<SpeakerEmbeddingHostResponse> {
  const blockedBeforeWait = blockedRelease?.error
  if (blockedBeforeWait) throw blockedBeforeWait
  const gate = releaseGate
  if (gate) await gate
  const blockedAfterWait = (() => blockedRelease?.error)()
  if (blockedAfterWait) throw blockedAfterWait
  if (ownerEpoch[owner] !== admittedEpoch) throw new Error('Speaker embedding processing was cancelled.')

  // No await between the epoch check, generation choice and pending-map insertion: release cannot race
  // a reserved request into an untracked fresh child on this single JS event loop.
  const generation = current?.state === 'active' ? current : spawnGeneration()
  const id = `g${generation.number}:r${requestNumber++}`
  const timeoutMs =
    request.type === 'diarize'
      ? DIARIZE_TIMEOUT_MS
      : generation.warm
        ? REQUEST_TIMEOUT_MS
        : COLD_START_TIMEOUT_MS
  return new Promise<SpeakerEmbeddingHostResponse>((resolve, reject) => {
    const timer = setTimeout(
      () => {
        generation.pending.delete(id)
        const failure = new Error(`Speaker embedding ${request.type} timed out.`)
        reject(failure)
        void terminateGeneration(generation, failure).catch((terminationError) => {
          mainLog.error('[speaker-embedding] timed-out helper did not exit:', asError(terminationError).message)
        })
      },
      timeoutMs
    )
    generation.pending.set(id, { resolve, reject, timer })
    try {
      generation.child.postMessage({ ...request, id })
    } catch (error) {
      generation.pending.delete(id)
      clearTimeout(timer)
      const failure = asError(error)
      reject(failure)
      void terminateGeneration(generation, failure).catch((terminationError) => {
        mainLog.error('[speaker-embedding] failed helper did not exit:', asError(terminationError).message)
      })
    }
  })
}

async function admitted<T>(
  owner: SpeakerEmbeddingOwner,
  bytes: number,
  run: (epoch: number) => Promise<T>
): Promise<T> {
  if (admittedRequests >= MAX_PENDING_REQUESTS || admittedPcmBytes + bytes > MAX_QUEUED_PCM_BYTES) {
    throw new SpeakerEmbeddingBusyError()
  }
  const epoch = ownerEpoch[owner]
  admittedRequests++
  admittedPcmBytes += bytes
  try {
    return await run(epoch)
  } finally {
    admittedPcmBytes -= bytes
    admittedRequests--
  }
}

/** Only authorized host work may delay another owner's release or supersede an older teardown. */
async function activeHostWork<T>(owner: SpeakerEmbeddingOwner, epoch: number, run: () => Promise<T>): Promise<T> {
  if (ownerEpoch[owner] !== epoch) throw new Error('Speaker embedding processing was cancelled.')
  let finishWork = (): void => {}
  const work: AdmittedWork = {
    done: new Promise<void>((resolve) => {
      finishWork = resolve
    }),
    finish: () => finishWork()
  }
  ownerAdmissionVersion[owner]++
  admittedWorkByOwner[owner].add(work)
  try {
    return await run()
  } finally {
    admittedWorkByOwner[owner].delete(work)
    work.finish()
  }
}

export async function speakerEmbeddingAvailable(
  model: string,
  owner: SpeakerEmbeddingOwner = 'live'
): Promise<boolean> {
  if (!model) return false
  try {
    await admitted(owner, 0, async (epoch) => {
      await assertLegacyRuntimeClosure('speaker embedding')
      return activeHostWork(owner, epoch, () => requestHost({ type: 'warmup', model }, owner, epoch))
    })
    return true
  } catch (error) {
    if (error instanceof SpeakerEmbeddingBusyError) throw error
    return false
  }
}

export async function computeSpeakerEmbedding(
  model: string,
  samples: Float32Array,
  owner: SpeakerEmbeddingOwner = 'live'
): Promise<Float32Array | null> {
  if (!(samples instanceof Float32Array)) throw new Error('Speaker PCM must be Float32 samples.')
  if (samples.length > SPEAKER_MAX_SAMPLES) throw new Error('Speaker PCM is too large.')
  for (const sample of samples) {
    if (!Number.isFinite(sample)) throw new Error('Speaker PCM samples must be finite.')
  }
  // Immutable admission accounting: caller-owned views may be detached/resized while this awaits.
  // Capacity refusal precedes authority refusal; valid work with capacity still returns null on denial.
  const admittedBytes = samples.byteLength
  return admitted(owner, admittedBytes, async (epoch) => {
    // Reserve before this allocation. A busy caller never creates a second PCM buffer.
    const pcm = new Float32Array(samples).buffer
    try {
      await assertLegacyRuntimeClosure('speaker embedding')
    } catch {
      return null
    }
    return activeHostWork(owner, epoch, async () => {
      const response = await requestHost({ type: 'embed', model, pcm }, owner, epoch)
      if (!(response.embedding instanceof ArrayBuffer)) throw new Error('Speaker helper returned no embedding.')
      const embedding = new Float32Array(response.embedding)
      if (embedding.length !== SPEAKER_EMBEDDING_DIMENSIONS) {
        throw new Error(`Speaker embedding must contain exactly ${SPEAKER_EMBEDDING_DIMENSIONS} values.`)
      }
      for (const value of embedding) {
        if (!Number.isFinite(value)) throw new Error('Speaker embedding values must be finite.')
      }
      return new Float32Array(embedding)
    })
  })
}

export interface DiarizedSpeakerSegment {
  startSec: number
  endSec: number
  speaker: string
  overlap: boolean
  nonOverlappedRatio: number
  embedding: Float32Array | null
}

function validateEmbeddingBuffer(buf: ArrayBuffer): Float32Array {
  const embedding = new Float32Array(buf)
  if (embedding.length !== SPEAKER_EMBEDDING_DIMENSIONS) {
    throw new Error(`Speaker embedding must contain exactly ${SPEAKER_EMBEDDING_DIMENSIONS} values.`)
  }
  for (const value of embedding) {
    if (!Number.isFinite(value)) throw new Error('Speaker embedding values must be finite.')
  }
  return new Float32Array(embedding)
}

function validateDiarizedSegments(raw: unknown): DiarizedSpeakerSegment[] {
  if (!Array.isArray(raw)) throw new Error('Speaker helper returned no diarization segments.')
  const out: DiarizedSpeakerSegment[] = []
  for (const item of raw as SpeakerDiarizedSegmentPayload[]) {
    if (
      !item ||
      typeof item !== 'object' ||
      !Number.isFinite(item.startSec) ||
      !Number.isFinite(item.endSec) ||
      item.endSec <= item.startSec ||
      typeof item.speaker !== 'string'
    ) {
      continue
    }
    let embedding: Float32Array | null = null
    if (item.embedding instanceof ArrayBuffer) {
      try {
        embedding = validateEmbeddingBuffer(item.embedding)
      } catch {
        embedding = null
      }
    }
    const ratio = Number.isFinite(item.nonOverlappedRatio)
      ? Math.max(0, Math.min(1, item.nonOverlappedRatio))
      : item.overlap
        ? 0.5
        : 1
    out.push({
      startSec: item.startSec,
      endSec: item.endSec,
      speaker: item.speaker,
      overlap: Boolean(item.overlap),
      nonOverlappedRatio: ratio,
      embedding
    })
  }
  return out
}

/**
 * Run neural PyAnnote 3.0 segmentation + overlap-masked CAM++ embeddings inside the isolated utility process.
 * Returns null if the runtime route is denied (cloud-only / missing runtime).
 */
export async function diarizeSpeakerAudio(input: {
  segmentationModel: string
  embeddingModel: string
  segmentationSha256?: string
  embeddingSha256?: string
  samples: Float32Array
  owner?: SpeakerEmbeddingOwner
  numClusters?: number
  threshold?: number
}): Promise<DiarizedSpeakerSegment[] | null> {
  if (!(input.samples instanceof Float32Array)) throw new Error('Speaker PCM must be Float32 samples.')
  if (input.samples.length === 0) return []
  if (input.samples.length > SPEAKER_DIARIZE_MAX_SAMPLES) throw new Error('Speaker diarization PCM is too large.')
  for (const sample of input.samples) {
    if (!Number.isFinite(sample)) throw new Error('Speaker PCM samples must be finite.')
  }
  const owner = input.owner ?? 'import'
  return admitted(owner, 0, async (epoch) => {
    try {
      await assertLegacyRuntimeClosure('speaker embedding')
    } catch {
      return null
    }
    const pcm = new Float32Array(input.samples).buffer
    return activeHostWork(owner, epoch, async () => {
      const response = await requestHost(
        {
          type: 'diarize',
          segmentationModel: input.segmentationModel,
          embeddingModel: input.embeddingModel,
          segmentationSha256: input.segmentationSha256,
          embeddingSha256: input.embeddingSha256,
          pcm,
          numClusters: input.numClusters,
          threshold: input.threshold
        },
        owner,
        epoch
      )
      return validateDiarizedSegments(response.segments)
    })
  })
}

/** Release this owner's use without killing a currently admitted request owned by the other path. */
export async function releaseSpeakerEmbedding(
  owner: SpeakerEmbeddingOwner
): Promise<'released' | 'superseded' | 'idle'> {
  ownerEpoch[owner]++
  const other: SpeakerEmbeddingOwner = owner === 'live' ? 'import' : 'live'
  const ownerVersion = ownerAdmissionVersion[owner]
  const otherVersion = ownerAdmissionVersion[other]
  const otherWorkAtRelease = [...admittedWorkByOwner[other]].map((work) => work.done)
  const hasNewOwner = (): boolean =>
    ownerAdmissionVersion[owner] !== ownerVersion || ownerAdmissionVersion[other] !== otherVersion
  // A shared native process cannot cancel only one request. Wait (bounded by the existing request/exit deadlines)
  // only for the other-owner work present at entry. Later admission belongs to a replacement consumer
  // and supersedes this teardown instead of extending its wait or being killed by it.
  await Promise.all(otherWorkAtRelease)
  if (hasNewOwner()) return 'superseded'
  if (blockedRelease) throw blockedRelease.error
  if (releaseGate) {
    await releaseGate
    return hasNewOwner() ? 'superseded' : 'released'
  }
  if (!current) return 'idle'
  await terminateGeneration(current, new Error('Speaker embedding processing was cancelled.'))
  return hasNewOwner() ? 'superseded' : 'released'
}

/** Quit-time teardown only: invalidate both owners and kill the live helper outright without waiting
 *  for releaseSpeakerEmbedding's owner coordination. Signal-only, never waits; safe when idle. */
export function killSpeakerEmbeddingHostForQuit(): void {
  ownerEpoch.live++
  ownerEpoch.import++
  try {
    current?.child.kill()
  } catch (error) {
    mainLog.warn('[speaker-embedding] quit-time kill failed:', asError(error).message)
  }
}
