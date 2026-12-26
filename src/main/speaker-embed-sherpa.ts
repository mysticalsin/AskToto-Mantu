/**
 * Pure child-side speaker embedding helper for utility processes that already own `sherpa-onnx-node`
 * (such as the lean packaged Parakeet host). Never loads the native addon itself; the caller passes
 * its child-owned `sherpa` module.
 */
import { SPEAKER_EMBEDDING_DIMENSIONS, SPEAKER_MAX_SAMPLES, SPEAKER_SAMPLE_RATE } from './speaker-embedding-protocol'

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface SherpaEmbeddingStream {
  acceptWaveform(input: { samples: Float32Array; sampleRate: number }): void
}

export interface SherpaEmbeddingExtractor {
  createStream(): SherpaEmbeddingStream
  compute(
    stream: SherpaEmbeddingStream,
    enableExternalBuffer: boolean
  ): Float32Array | number[] | Promise<Float32Array | number[]>
}

export interface SherpaEmbeddingAddon {
  SpeakerEmbeddingExtractor: new (config: {
    model: string
    numThreads: number
    provider: string
  }) => SherpaEmbeddingExtractor
}

const cachedByAddon = new WeakMap<object, Map<string, SherpaEmbeddingExtractor>>()

function getOrCreateExtractor(sherpa: SherpaEmbeddingAddon, modelPath: string): SherpaEmbeddingExtractor {
  if (typeof modelPath !== 'string' || !modelPath.trim()) {
    throw new Error('Invalid speaker embedding model path.')
  }
  let byModel = cachedByAddon.get(sherpa as unknown as object)
  if (!byModel) {
    byModel = new Map()
    cachedByAddon.set(sherpa as unknown as object, byModel)
  }
  const existing = byModel.get(modelPath)
  if (existing) return existing
  const created = new sherpa.SpeakerEmbeddingExtractor({
    model: modelPath,
    numThreads: 1,
    provider: 'cpu'
  })
  byModel.set(modelPath, created)
  return created
}

export function warmupSherpaEmbeddingInProcess(sherpa: SherpaEmbeddingAddon, modelPath: string): void {
  getOrCreateExtractor(sherpa, modelPath)
}

/**
 * Compute one 512-dim speaker embedding inside a child process that already holds `sherpa-onnx-node`.
 * Uses `enableExternalBuffer = false` (MQA-237) so Electron never sees an external N-API ArrayBuffer.
 */
export async function computeSherpaEmbeddingInProcess(
  sherpa: SherpaEmbeddingAddon,
  modelPath: string,
  pcmBuffer: ArrayBuffer
): Promise<ArrayBuffer> {
  if (!(pcmBuffer instanceof ArrayBuffer) || pcmBuffer.byteLength % Float32Array.BYTES_PER_ELEMENT !== 0) {
    throw new Error('Speaker PCM must be an aligned Float32 buffer.')
  }
  const samples = new Float32Array(pcmBuffer)
  if (samples.length > SPEAKER_MAX_SAMPLES) throw new Error('Speaker PCM is too large.')
  for (const sample of samples) {
    if (!Number.isFinite(sample)) throw new Error('Speaker PCM samples must be finite.')
  }
  const nativeExtractor = getOrCreateExtractor(sherpa, modelPath)
  const stream = nativeExtractor.createStream()
  stream.acceptWaveform({ samples, sampleRate: SPEAKER_SAMPLE_RATE })
  const result = await nativeExtractor.compute(stream, false)
  const embedding = result instanceof Float32Array ? new Float32Array(result) : Float32Array.from(result)
  if (embedding.length !== SPEAKER_EMBEDDING_DIMENSIONS) {
    throw new Error(`Speaker embedding must contain exactly ${SPEAKER_EMBEDDING_DIMENSIONS} values.`)
  }
  for (const value of embedding) {
    if (!Number.isFinite(value)) throw new Error('Speaker embedding values must be finite.')
  }
  return embedding.buffer
}
