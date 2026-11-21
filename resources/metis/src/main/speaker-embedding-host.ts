/** Native speaker-embedding utility-process entry. No parent module may load sherpa. */

/* eslint-disable @typescript-eslint/no-explicit-any */

import {
  SPEAKER_EMBEDDING_DIMENSIONS,
  SPEAKER_MAX_LOCAL_SPEAKERS,
  SPEAKER_MAX_SAMPLES,
  SPEAKER_MIN_TURN_SAMPLES,
  SPEAKER_SAMPLE_RATE,
  type SpeakerEmbeddingHostRequest,
  type SpeakerTurnWire
} from './speaker-embedding-protocol'
import { groupTurns, sliceSpeakerAudio } from './speaker-turns'

export interface SpeakerEmbeddingHostPort {
  on(event: 'message', listener: (event: { data?: unknown } | unknown) => void): unknown
  postMessage(message: Record<string, unknown>): void
  start?(): void
}

interface HostDependencies {
  loadSherpa?: () => any
  logError?: (...args: unknown[]) => void
}

function defaultLoadSherpa(): any {
  // Deliberately inside this child-only entry: it owns the native addon and ONNX runtime.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('sherpa-onnx-node')
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function validModel(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

/** The request's PCM as validated Float32 samples: aligned, at most 30 s, every sample finite. */
function readSamples(pcm: unknown): Float32Array {
  if (!(pcm instanceof ArrayBuffer) || pcm.byteLength % Float32Array.BYTES_PER_ELEMENT !== 0) {
    throw new Error('Speaker PCM must be an aligned Float32 buffer.')
  }
  const samples = new Float32Array(pcm)
  if (samples.length > SPEAKER_MAX_SAMPLES) throw new Error('Speaker PCM is too large.')
  for (const sample of samples) {
    if (!Number.isFinite(sample)) throw new Error('Speaker PCM samples must be finite.')
  }
  return samples
}

async function embeddingOf(nativeExtractor: any, samples: Float32Array): Promise<Float32Array> {
  const stream = nativeExtractor.createStream()
  stream.acceptWaveform({ samples, sampleRate: SPEAKER_SAMPLE_RATE })
  // MQA-237: false forces an ordinary copied ArrayBuffer; Electron forbids N-API external buffers.
  const result = (await nativeExtractor.compute(stream, false)) as Float32Array | number[]
  const embedding = result instanceof Float32Array ? new Float32Array(result) : Float32Array.from(result)
  if (embedding.length !== SPEAKER_EMBEDDING_DIMENSIONS) {
    throw new Error(`Speaker embedding must contain exactly ${SPEAKER_EMBEDDING_DIMENSIONS} values.`)
  }
  for (const value of embedding) {
    if (!Number.isFinite(value)) throw new Error('Speaker embedding values must be finite.')
  }
  return embedding
}

/** Segments from the diarizer as turns inside the window, locals renumbered by first appearance. Not capped here:
 *  the diarizer's clustering can return more voices than we keep, and their overlap must still be cut out of
 *  the audio of the voices we do keep. */
function toTurns(segments: unknown, windowSeconds: number): SpeakerTurnWire[] {
  if (!Array.isArray(segments)) throw new Error('Speaker segmentation returned no segments.')
  const ordered = (segments as Array<{ start: number; end: number; speaker: number }>)
    .filter((s) => Number.isFinite(s.start) && Number.isFinite(s.end) && Number.isFinite(s.speaker))
    .sort((a, b) => a.start - b.start)
  const locals = new Map<number, number>()
  const turns: SpeakerTurnWire[] = []
  for (const segment of ordered) {
    if (!locals.has(segment.speaker)) locals.set(segment.speaker, locals.size)
    const local = locals.get(segment.speaker) as number
    const start = Math.max(0, segment.start)
    const end = Math.min(windowSeconds, segment.end)
    if (end > start) turns.push({ start, end, local })
  }
  return turns
}

export function attachSpeakerEmbeddingHost(port: SpeakerEmbeddingHostPort, dependencies: HostDependencies = {}): void {
  const loadSherpa = dependencies.loadSherpa ?? defaultLoadSherpa
  const logError = dependencies.logError ?? console.error
  let sherpa: any | undefined
  let extractor: any | null = null
  let extractorModel: string | null = null
  let diarizer: any | null = null
  let diarizerModels: { model: string; segmentation: string } | null = null
  let queue = Promise.resolve()

  function native(): any {
    if (sherpa === undefined) sherpa = loadSherpa()
    return sherpa
  }

  function getExtractor(model: string): any {
    if (extractor) {
      if (extractorModel !== model) throw new Error('Speaker embedding model changed while the helper was active.')
      return extractor
    }
    const sherpa = native()
    extractor = new sherpa.SpeakerEmbeddingExtractor({ model, numThreads: 1, provider: 'cpu' })
    extractorModel = model
    return extractor
  }

  /** Window analysis: segmentation plus the same embedding model, built on first use and then reused. */
  function getDiarizer(model: string, segmentation: string): any {
    if (diarizer) {
      if (diarizerModels?.model !== model || diarizerModels.segmentation !== segmentation) {
        throw new Error('Speaker segmentation model changed while the helper was active.')
      }
      return diarizer
    }
    const built = new (native().OfflineSpeakerDiarization)({
      segmentation: { pyannote: { model: segmentation }, numThreads: 1 },
      embedding: { model, numThreads: 1 },
      clustering: { numClusters: -1, threshold: 0.5 },
      minDurationOn: 0.3,
      minDurationOff: 0.5
    })
    if (built.sampleRate !== SPEAKER_SAMPLE_RATE) {
      throw new Error(`Speaker segmentation expects ${built.sampleRate} Hz audio, not ${SPEAKER_SAMPLE_RATE}.`)
    }
    diarizer = built
    diarizerModels = { model, segmentation }
    return built
  }

  async function handle(raw: unknown): Promise<void> {
    const request = raw as Partial<SpeakerEmbeddingHostRequest>
    if (!request || typeof request !== 'object' || typeof request.id !== 'string') return
    try {
      if (
        (request.type !== 'warmup' && request.type !== 'embed' && request.type !== 'diarize') ||
        !validModel(request.model)
      ) {
        throw new Error('Invalid speaker embedding request.')
      }
      if (request.type === 'warmup') {
        getExtractor(request.model)
        port.postMessage({ type: 'result', id: request.id })
        return
      }
      const pcm = (request as Partial<{ pcm: ArrayBuffer }>).pcm
      if (request.type === 'diarize') {
        const segmentation = (request as Partial<{ segmentation: unknown }>).segmentation
        if (!validModel(segmentation)) throw new Error('Invalid speaker segmentation model.')
        const samples = readSamples(pcm)
        const nativeExtractor = getExtractor(request.model)
        const segments = await getDiarizer(request.model, segmentation).process(samples)
        const allTurns = toTurns(segments, samples.length / SPEAKER_SAMPLE_RATE)
        const turns = allTurns.filter((turn) => turn.local < SPEAKER_MAX_LOCAL_SPEAKERS)
        const speakers: Array<{ local: number; speechMs: number; embedding: ArrayBufferLike | null }> = []
        // Overlap is cut against every voice first; only then are the kept voices capped.
        for (const group of groupTurns(allTurns, samples.length).filter((g) => g.local < SPEAKER_MAX_LOCAL_SPEAKERS)) {
          const clean = sliceSpeakerAudio(samples, group.ranges, SPEAKER_MIN_TURN_SAMPLES)
          const embedding = clean ? (await embeddingOf(nativeExtractor, clean)).buffer : null
          speakers.push({ local: group.local, speechMs: group.speechMs, embedding })
        }
        port.postMessage({ type: 'result', id: request.id, turns, speakers })
        return
      }
      const samples = readSamples(pcm)
      const embedding = await embeddingOf(getExtractor(request.model), samples)
      port.postMessage({ type: 'result', id: request.id, embedding: embedding.buffer })
    } catch (error) {
      const detail = message(error)
      logError('[speaker-embedding-host]', detail)
      port.postMessage({ type: 'error', id: request.id, message: detail })
    }
  }

  port.on('message', (event) => {
    const raw = event && typeof event === 'object' && 'data' in event ? (event as { data: unknown }).data : event
    queue = queue.then(
      () => handle(raw),
      () => handle(raw)
    )
  })
  port.start?.()
}

const parentPort = (process as NodeJS.Process & { parentPort?: SpeakerEmbeddingHostPort }).parentPort
if (parentPort) attachSpeakerEmbeddingHost(parentPort)
