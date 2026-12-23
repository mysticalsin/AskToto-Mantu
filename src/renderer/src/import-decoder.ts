import { IMPORT_CHUNK_SEC, IMPORT_SAMPLE_RATE, decodeAndResampleToMono16k } from './lib/import-audio'
import { ImportChunker, mixToMono, pcmToMono, splitAtPauses, type PcmSampleFormat } from './lib/import-stream-decode'

type Start = { jobId: string; skipThrough: number }
type SourceChunk = { jobId: string; bytes: Uint8Array; done: boolean }
type StreamConfig =
  | {
      kind: 'encoded'
      codec: string
      sampleRate: number
      numberOfChannels: number
      description?: Uint8Array
      durationSec: number | null
    }
  | {
      kind: 'pcm'
      sampleFormat: PcmSampleFormat
      sampleRate: number
      numberOfChannels: number
      durationSec: number | null
    }
type Packet = { data: Uint8Array; timestampUs: number; durationUs: number }

interface ImportDecoderApi {
  ready(): void
  onStart(callback: (payload: Start) => void): () => void
  onSourceChunk(callback: (payload: SourceChunk) => void): () => void
  onStreamConfig(callback: (payload: { jobId: string; config: StreamConfig }) => void): () => void
  onPackets(callback: (payload: { jobId: string; packets: Packet[]; done: boolean }) => void): () => void
  acknowledgeSource(jobId: string): void
  submitChunk(payload: { jobId: string; seq: number; totalChunks: number; samples: Float32Array }): Promise<void>
  complete(jobId: string): Promise<void>
  fail(jobId: string, error: string): Promise<void>
}

declare global {
  interface Window {
    importDecoder: ImportDecoderApi
  }
}

// MEETINGS-FR-26: the sentence the job fails with when WebCodecs refuses the codec.
const UNSUPPORTED_AUDIO_MESSAGE = "This recording's audio format isn't supported."
const CHUNK_LENGTH = Math.max(1, Math.round(IMPORT_CHUNK_SEC * IMPORT_SAMPLE_RATE))

let start: Start | null = null
let parts: Uint8Array[] = []
let byteLength = 0
let decoding = false
let failed = false

function copyChunk(bytes: Uint8Array): Uint8Array {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy
}

async function failJob(jobId: string, error: unknown): Promise<void> {
  if (failed) return
  failed = true
  const raw = error instanceof Error ? error.message : String(error)
  // ImportDecoderFailedSchema (src/shared/ipc.ts) requires a 1-800 char string; an empty or oversized
  // message fails validation and leaves the job stuck non-terminal, blocking the whole FIFO queue.
  await window.importDecoder.fail(jobId, (raw || 'Unknown decoder error').slice(0, 800))
}

// ---------------------------------------------------------------------------------------------------------------
// Whole-file fallback: containers main does not stream (WebM, Ogg, FLAC, fragmented MP4).

async function decode(): Promise<void> {
  if (!start || decoding) return
  decoding = true
  const active = start
  try {
    const source = new Uint8Array(byteLength)
    let offset = 0
    for (const part of parts) {
      source.set(part, offset)
      offset += part.byteLength
    }
    // Release transport buffers before Chromium creates its decoded PCM buffer.
    parts = []
    byteLength = 0
    const samples = await decodeAndResampleToMono16k(source.buffer)
    const windows = splitAtPauses(samples, CHUNK_LENGTH)
    for (let seq = active.skipThrough; seq < windows.length; seq++) {
      await window.importDecoder.submitChunk({
        jobId: active.jobId,
        seq,
        totalChunks: windows.length,
        // Own only the one IPC window in flight. Keeping `chunkAudio(samples)` here would allocate a
        // second full-recording worth of PCM before main has transcribed the first window.
        samples: samples.slice(...windows[seq])
      })
    }
    await window.importDecoder.complete(active.jobId)
  } catch (error) {
    await failJob(active.jobId, error)
  } finally {
    decoding = false
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Streaming path: main sends the audio track's packets batch by batch; WebCodecs decodes them.

interface StreamState {
  jobId: string
  config: StreamConfig
  chunker: ImportChunker
  decoder: AudioDecoder | null
  decoded: AudioData[]
  decoderError: Error | null
}

let stream: StreamState | null = null
let queue: Promise<void> = Promise.resolve()

function planesOf(data: AudioData): Float32Array[] {
  const planes: Float32Array[] = []
  for (let channel = 0; channel < data.numberOfChannels; channel++) {
    const plane = new Float32Array(data.numberOfFrames)
    data.copyTo(plane, { planeIndex: channel, format: 'f32-planar' })
    planes.push(plane)
  }
  return planes
}

async function openStream(jobId: string, skipThrough: number, config: StreamConfig): Promise<void> {
  const chunker = new ImportChunker({
    outRate: IMPORT_SAMPLE_RATE,
    chunkLength: CHUNK_LENGTH,
    skipThrough,
    // totalChunks 0: a streaming decoder learns the count at the end (ImportJobManager.finishDecoding).
    submit: (seq, samples) => window.importDecoder.submitChunk({ jobId, seq, totalChunks: 0, samples })
  })
  const state: StreamState = { jobId, config, chunker, decoder: null, decoded: [], decoderError: null }
  if (config.kind === 'encoded') {
    const decoderConfig: AudioDecoderConfig = {
      codec: config.codec,
      sampleRate: config.sampleRate,
      numberOfChannels: config.numberOfChannels,
      ...(config.description ? { description: config.description } : {})
    }
    const support = await AudioDecoder.isConfigSupported(decoderConfig).catch(() => ({ supported: false }))
    if (!support.supported) throw new Error(UNSUPPORTED_AUDIO_MESSAGE)
    state.decoder = new AudioDecoder({
      output: (data) => state.decoded.push(data),
      error: (error) => {
        state.decoderError = error instanceof Error ? error : new Error(String(error))
      }
    })
    state.decoder.configure(decoderConfig)
  }
  stream = state
}

async function decodeBatch(state: StreamState, packets: Packet[]): Promise<void> {
  if (state.config.kind === 'pcm') {
    for (const packet of packets) {
      await state.chunker.push(
        pcmToMono(packet.data, state.config.sampleFormat, state.config.numberOfChannels),
        state.config.sampleRate
      )
    }
    return
  }
  const decoder = state.decoder as AudioDecoder
  for (const packet of packets) {
    decoder.decode(
      new EncodedAudioChunk({
        type: 'key',
        timestamp: packet.timestampUs,
        duration: packet.durationUs,
        data: packet.data
      })
    )
  }
  await decoder.flush()
  if (state.decoderError) throw state.decoderError
  const decoded = state.decoded.splice(0)
  try {
    for (const data of decoded) await state.chunker.push(mixToMono(planesOf(data)), data.sampleRate)
  } finally {
    for (const data of decoded) data.close()
  }
}

async function finishStream(state: StreamState): Promise<void> {
  await state.chunker.finish()
  state.decoder?.close()
  stream = null
  await window.importDecoder.complete(state.jobId)
}

// ---------------------------------------------------------------------------------------------------------------

window.importDecoder.onStart((payload) => {
  start = payload
  parts = []
  byteLength = 0
  failed = false
})

window.importDecoder.onSourceChunk((payload) => {
  if (!start || payload.jobId !== start.jobId) return
  if (payload.bytes.byteLength) {
    const part = copyChunk(payload.bytes)
    parts.push(part)
    byteLength += part.byteLength
  }
  // Back-pressure: main sends the next source segment only after this acknowledgement, so a large file
  // cannot pile up hundreds of IPC payloads in memory.
  window.importDecoder.acknowledgeSource(payload.jobId)
  if (payload.done) void decode()
})

window.importDecoder.onStreamConfig((payload) => {
  const active = start
  if (!active || payload.jobId !== active.jobId) return
  queue = queue.then(async () => {
    try {
      await openStream(active.jobId, active.skipThrough, payload.config)
      window.importDecoder.acknowledgeSource(active.jobId)
    } catch (error) {
      await failJob(active.jobId, error)
    }
  })
})

window.importDecoder.onPackets((payload) => {
  queue = queue.then(async () => {
    const state = stream
    if (!state || failed || payload.jobId !== state.jobId) return
    try {
      await decodeBatch(state, payload.packets)
      // Acknowledged only once the batch is decoded and its chunks are handed to main: this is the back-pressure
      // that keeps one batch, not the recording, in this window.
      window.importDecoder.acknowledgeSource(state.jobId)
      if (payload.done) await finishStream(state)
    } catch (error) {
      state.decoder?.close()
      stream = null
      await failJob(state.jobId, error)
    }
  })
})

// Main waits for this handshake before sending any source bytes. Without it a fast local file could
// arrive between did-finish-load and the module registering its IPC listeners.
window.importDecoder.ready()
