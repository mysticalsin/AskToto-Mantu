/** Native speaker-embedding utility-process entry. No parent module may load sherpa. */

/* eslint-disable @typescript-eslint/no-explicit-any */

import { cpus, totalmem } from 'node:os'
import { computeLowResourceProfile, marketedRamGB } from '@shared/device-budget'
import {
  SPEAKER_DIARIZE_MAX_SAMPLES,
  SPEAKER_EMBEDDING_DIMENSIONS,
  SPEAKER_MAX_SAMPLES,
  SPEAKER_SAMPLE_RATE,
  type SpeakerDiarizedSegmentPayload,
  type SpeakerEmbeddingHostRequest
} from './speaker-embedding-protocol'
import {
  createOfflineSpeakerDiarizer,
  type DiarizationSegment
} from './speaker-diarization-offline'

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

export function attachSpeakerEmbeddingHost(
  port: SpeakerEmbeddingHostPort,
  dependencies: HostDependencies = {}
): void {
  const loadSherpa = dependencies.loadSherpa ?? defaultLoadSherpa
  const logError = dependencies.logError ?? console.error
  let sherpa: any | undefined
  let extractor: any | null = null
  let extractorModel: string | null = null
  let diarizer: ReturnType<typeof createOfflineSpeakerDiarizer> | null = null
  let diarizerKey: string | null = null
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

  function getDiarizer(req: {
    segmentationModel: string
    embeddingModel: string
    segmentationSha256?: string
    embeddingSha256?: string
    numClusters?: number
    threshold?: number
  }): ReturnType<typeof createOfflineSpeakerDiarizer> {
    const key = [
      req.segmentationModel,
      req.embeddingModel,
      req.segmentationSha256 ?? '',
      req.embeddingSha256 ?? '',
      req.numClusters ?? -1,
      req.threshold ?? 0.5
    ].join('|')
    if (diarizer && diarizerKey === key) return diarizer
    try {
      ;(diarizer as { free?: () => void } | null)?.free?.()
    } catch {
      // Best-effort native release before replacing diarizer instance
    }
    diarizer = createOfflineSpeakerDiarizer({
      segmentationModelPath: req.segmentationModel,
      embeddingModelPath: req.embeddingModel,
      segmentationSha256: req.segmentationSha256,
      embeddingSha256: req.embeddingSha256,
      numClusters: req.numClusters,
      threshold: req.threshold,
      loadSherpa: native,
      logWarn: (msg) => logError('[speaker-embedding-host]', msg)
    })
    diarizerKey = key
    return diarizer
  }

  /**
   * Extract pure non-overlapped audio sub-windows for segment `idx` (PyAnnote 3.1 / Senko pattern).
   * - Strips cross-speaker overlap intervals so crosstalk never poisons embeddings.
   * - Splits long pure runs (> 3.5s) into overlapping 2.4s windows (1.8s hop, max 4 per segment) so
   *   mid-segment speaker handoffs are caught and NME-SC / VBx gets dense within-speaker variance.
   */
  function pureSegmentSubWindows(
    samples: Float32Array,
    segments: readonly DiarizationSegment[],
    idx: number,
    budgetRemaining: number
  ): Array<{ startSec: number; endSec: number; slice: Float32Array; nonOverlappedRatio: number; overlap: boolean }> {
    const seg = segments[idx]
    const segStart = Math.max(0, Math.floor(seg.startSec * SPEAKER_SAMPLE_RATE))
    const segEnd = Math.min(samples.length, Math.ceil(seg.endSec * SPEAKER_SAMPLE_RATE))
    const totalLen = Math.max(0, segEnd - segStart)
    if (totalLen === 0) {
      return [{ startSec: seg.startSec, endSec: seg.endSec, slice: new Float32Array(0), nonOverlappedRatio: 0, overlap: seg.overlap }]
    }

    // Collect intervals within [segStart, segEnd) where another speaker is simultaneously talking.
    const blocked: Array<[number, number]> = []
    for (let j = 0; j < segments.length; j++) {
      if (j === idx || segments[j].speaker === seg.speaker) continue
      const oStart = Math.max(segStart, Math.floor(segments[j].startSec * SPEAKER_SAMPLE_RATE))
      const oEnd = Math.min(segEnd, Math.ceil(segments[j].endSec * SPEAKER_SAMPLE_RATE))
      if (oEnd > oStart) blocked.push([oStart, oEnd])
    }

    const pureRuns: Array<[number, number]> = []
    let pureLen = 0
    if (blocked.length === 0) {
      pureRuns.push([segStart, segEnd])
      pureLen = totalLen
    } else {
      blocked.sort((a, b) => a[0] - b[0])
      const merged: Array<[number, number]> = []
      for (const iv of blocked) {
        const prev = merged[merged.length - 1]
        if (prev && iv[0] <= prev[1]) prev[1] = Math.max(prev[1], iv[1])
        else merged.push([iv[0], iv[1]])
      }
      let cursor = segStart
      for (const [bStart, bEnd] of merged) {
        if (bStart > cursor) {
          pureRuns.push([cursor, bStart])
          pureLen += bStart - cursor
        }
        cursor = Math.max(cursor, bEnd)
      }
      if (cursor < segEnd) {
        pureRuns.push([cursor, segEnd])
        pureLen += segEnd - cursor
      }
    }

    const nonOverlappedRatio = pureLen / totalLen
    const pureSec = pureLen / SPEAKER_SAMPLE_RATE

    // Sub-window long pure-speech turns (> 3.5s) when sub-window budget allows
    if (pureSec > 3.5 && budgetRemaining >= 2) {
      const winSamples = Math.floor(2.4 * SPEAKER_SAMPLE_RATE)
      const hopSamples = Math.floor(1.8 * SPEAKER_SAMPLE_RATE)
      const minTailSamples = Math.floor(0.9 * SPEAKER_SAMPLE_RATE)
      const maxPerSegment = Math.min(4, budgetRemaining)
      const out: Array<{ startSec: number; endSec: number; slice: Float32Array; nonOverlappedRatio: number; overlap: boolean }> = []
      for (const [rStart, rEnd] of pureRuns) {
        if (out.length >= maxPerSegment) break
        const runLen = rEnd - rStart
        if (runLen < Math.floor(0.35 * SPEAKER_SAMPLE_RATE)) continue
        if (runLen <= winSamples + minTailSamples || out.length + 1 === maxPerSegment) {
          const cappedEnd = Math.min(rEnd, rStart + SPEAKER_MAX_SAMPLES)
          out.push({
            startSec: rStart / SPEAKER_SAMPLE_RATE,
            endSec: cappedEnd / SPEAKER_SAMPLE_RATE,
            slice: samples.subarray(rStart, cappedEnd),
            nonOverlappedRatio: 1,
            overlap: false
          })
          if (out.length >= maxPerSegment) break
          continue
        }
        for (let ws = rStart; ws < rEnd && out.length < maxPerSegment; ws += hopSamples) {
          const isLastAllowed = out.length + 1 >= maxPerSegment
          const rawEnd = isLastAllowed ? rEnd : Math.min(rEnd, ws + winSamples)
          const we = Math.min(rawEnd, ws + SPEAKER_MAX_SAMPLES)
          if (we - ws < minTailSamples && ws > rStart && !isLastAllowed) break
          out.push({
            startSec: ws / SPEAKER_SAMPLE_RATE,
            endSec: we / SPEAKER_SAMPLE_RATE,
            slice: samples.subarray(ws, we),
            nonOverlappedRatio: 1,
            overlap: false
          })
          if (rawEnd >= rEnd) break
        }
        if (out.length >= maxPerSegment) break
      }
      if (out.length > 0) return out
    }

    // Fast path: single pure slice (never splice disjoint pure runs across an overlap gap)
    if (blocked.length === 0) {
      const cappedEnd = Math.min(segEnd, segStart + SPEAKER_MAX_SAMPLES)
      return [
        {
          startSec: seg.startSec,
          endSec: cappedEnd / SPEAKER_SAMPLE_RATE,
          slice: samples.subarray(segStart, cappedEnd),
          nonOverlappedRatio: 1,
          overlap: seg.overlap
        }
      ]
    }
    const minPureRunSamples = Math.floor(0.3 * SPEAKER_SAMPLE_RATE)
    const validRuns = pureRuns.filter(([rStart, rEnd]) => rEnd - rStart >= minPureRunSamples)
    if (validRuns.length > 0) {
      // Emit individual continuous pure runs (up to budget) so overlap gaps never create hard audio splices.
      const limit = Math.min(validRuns.length, Math.max(1, Math.min(4, budgetRemaining)))
      const sortedByLen = [...validRuns].sort((a, b) => b[1] - b[0] - (a[1] - a[0])).slice(0, limit)
      sortedByLen.sort((a, b) => a[0] - b[0])
      return sortedByLen.map(([rStart, rEnd]) => {
        const cappedEnd = Math.min(rEnd, rStart + SPEAKER_MAX_SAMPLES)
        return {
          startSec: rStart / SPEAKER_SAMPLE_RATE,
          endSec: cappedEnd / SPEAKER_SAMPLE_RATE,
          slice: samples.subarray(rStart, cappedEnd),
          nonOverlappedRatio,
          overlap: seg.overlap
        }
      })
    }
    const cappedEnd = Math.min(segEnd, segStart + SPEAKER_MAX_SAMPLES)
    return [
      {
        startSec: seg.startSec,
        endSec: cappedEnd / SPEAKER_SAMPLE_RATE,
        slice: samples.subarray(segStart, cappedEnd),
        nonOverlappedRatio,
        overlap: seg.overlap
      }
    ]
  }

  async function computeOneEmbedding(nativeExtractor: any, samples: Float32Array): Promise<Float32Array> {
    const stream = nativeExtractor.createStream()
    // Copy subarrays into an exact-sized Float32Array so native addons never read past window bounds
    // or retain the parent meeting's backing ArrayBuffer.
    const bounded =
      samples.byteOffset !== 0 || samples.byteLength !== samples.buffer.byteLength
        ? Float32Array.from(samples)
        : samples
    try {
      stream.acceptWaveform({ samples: bounded, sampleRate: SPEAKER_SAMPLE_RATE })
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
    } finally {
      try {
        ;(stream as { free?: () => void }).free?.()
      } catch {
        // Best-effort native stream release
      }
    }
  }

  /**
   * Zero-PyAnnote adaptive Energy-VAD segmenter for ultra-low-RAM (<= 4 GB) laptops.
   * Produces clean utterance-level speech intervals in < 1 ms with ~0 MB extra memory so CAM++ +
   * NME-SC + VBx HMM runs inside ~250 MB RSS instead of PyAnnote's ~1 GB ONNX arena.
   */
  function lightweightEnergyVadSegments(samples: Float32Array): DiarizationSegment[] {
    const frameSamples = Math.floor(0.03 * SPEAKER_SAMPLE_RATE) // 30 ms frames
    const frameCount = Math.floor(samples.length / frameSamples)
    if (frameCount === 0) return []
    const rms = new Float32Array(frameCount)
    for (let f = 0; f < frameCount; f++) {
      let sum = 0
      const base = f * frameSamples
      for (let k = 0; k < frameSamples; k++) {
        const s = samples[base + k]
        sum += s * s
      }
      rms[f] = Math.sqrt(sum / frameSamples)
    }
    const sortedRms = Float32Array.from(rms).sort()
    const p90 = sortedRms[Math.floor(frameCount * 0.9)] ?? 0
    if (p90 < 0.004) return []
    const threshold = Math.max(0.008, p90 * 0.12)
    const minPauseFrames = Math.round(0.28 / 0.03)
    const minSpeechFrames = Math.round(0.35 / 0.03)

    const rawRuns: Array<[number, number]> = []
    let inSpeech = false
    let startF = 0
    let silentRun = 0
    for (let f = 0; f < frameCount; f++) {
      if (rms[f] >= threshold) {
        if (!inSpeech) {
          inSpeech = true
          startF = f
        }
        silentRun = 0
      } else if (inSpeech) {
        silentRun++
        if (silentRun >= minPauseFrames) {
          const endF = f - silentRun + 1
          if (endF - startF >= minSpeechFrames) rawRuns.push([startF, endF])
          inSpeech = false
          silentRun = 0
        }
      }
    }
    if (inSpeech) {
      const endF = frameCount - silentRun
      if (endF - startF >= minSpeechFrames) rawRuns.push([startF, endF])
    }
    return rawRuns.map(([sF, eF], idx) => ({
      startSec: (sF * frameSamples) / SPEAKER_SAMPLE_RATE,
      endSec: Math.min(samples.length, eF * frameSamples) / SPEAKER_SAMPLE_RATE,
      speaker: `Speaker ${(idx % 2) + 1}`,
      overlap: false
    }))
  }

  async function handle(raw: unknown): Promise<void> {
    const request = raw as Partial<SpeakerEmbeddingHostRequest>
    if (!request || typeof request !== 'object' || typeof request.id !== 'string') {
      port.postMessage({ type: 'error', id: '', message: 'Invalid speaker request: missing id.' })
      return
    }
    try {
      if (request.type === 'diarize') {
        const dReq = request as Extract<SpeakerEmbeddingHostRequest, { type: 'diarize' }>
        const hw = computeLowResourceProfile(cpus().length, marketedRamGB(totalmem()), process.platform)
        const useLightweightVad = dReq.lightweightVadOnly ?? hw.useLightweightVadDiarization
        if (!validModel(dReq.embeddingModel) || (!useLightweightVad && !validModel(dReq.segmentationModel))) {
          throw new Error('Invalid speaker diarization request.')
        }
        const pcm = dReq.pcm
        if (!(pcm instanceof ArrayBuffer) || pcm.byteLength % Float32Array.BYTES_PER_ELEMENT !== 0) {
          throw new Error('Speaker PCM must be an aligned Float32 buffer.')
        }
        const samples = new Float32Array(pcm)
        if (samples.length > SPEAKER_DIARIZE_MAX_SAMPLES) throw new Error('Speaker diarization PCM is too large.')
        for (const sample of samples) {
          if (!Number.isFinite(sample)) throw new Error('Speaker PCM samples must be finite.')
        }
        let segments: DiarizationSegment[]
        if (useLightweightVad) {
          segments = lightweightEnergyVadSegments(samples)
        } else {
          const offline = getDiarizer(dReq)
          const result = await offline.diarize(samples)
          if (!result.ok) {
            throw new Error(`Speaker diarization refused (${result.reason}).`)
          }
          segments = result.segments
        }
        const nativeExtractor = segments.length > 0 ? getExtractor(dReq.embeddingModel) : null
        const payload: SpeakerDiarizedSegmentPayload[] = []
        const requestedCap =
          typeof dReq.maxSubWindows === 'number' && Number.isFinite(dReq.maxSubWindows)
            ? Math.floor(dReq.maxSubWindows)
            : hw.diarizationMaxSubWindows
        let subWindowBudget = Math.max(16, Math.min(96, requestedCap))
        for (let i = 0; i < segments.length; i++) {
          const seg = segments[i]
          const remainingAfter = segments.length - 1 - i
          const segBudget = Math.max(1, subWindowBudget - remainingAfter)
          const subWindows = pureSegmentSubWindows(samples, segments, i, segBudget)
          for (const win of subWindows) {
            let embBuf: ArrayBuffer | null = null
            if (nativeExtractor && win.slice.length >= Math.floor(0.25 * SPEAKER_SAMPLE_RATE)) {
              try {
                embBuf = (await computeOneEmbedding(nativeExtractor, win.slice)).buffer as ArrayBuffer
              } catch {
                embBuf = null
              }
            }
            payload.push({
              startSec: win.startSec,
              endSec: win.endSec,
              speaker: seg.speaker,
              overlap: win.overlap,
              nonOverlappedRatio: win.nonOverlappedRatio,
              embedding: embBuf
            })
            if (subWindowBudget > 0) subWindowBudget--
          }
        }
        port.postMessage({ type: 'result', id: request.id, segments: payload })
        return
      }
      if ((request.type !== 'warmup' && request.type !== 'embed') || !validModel(request.model)) {
        throw new Error('Invalid speaker embedding request.')
      }
      if (request.type === 'warmup') {
        getExtractor(request.model)
        port.postMessage({ type: 'result', id: request.id })
        return
      }
      const pcm = (request as Partial<{ pcm: ArrayBuffer }>).pcm
      if (!(pcm instanceof ArrayBuffer) || pcm.byteLength % Float32Array.BYTES_PER_ELEMENT !== 0) {
        throw new Error('Speaker PCM must be an aligned Float32 buffer.')
      }
      const samples = new Float32Array(pcm)
      if (samples.length > SPEAKER_MAX_SAMPLES) throw new Error('Speaker PCM is too large.')
      for (const sample of samples) {
        if (!Number.isFinite(sample)) throw new Error('Speaker PCM samples must be finite.')
      }
      const nativeExtractor = getExtractor(request.model)
      const embedding = await computeOneEmbedding(nativeExtractor, samples)
      port.postMessage({ type: 'result', id: request.id, embedding: embedding.buffer })
    } catch (error) {
      const detail = message(error)
      logError('[speaker-embedding-host]', detail)
      port.postMessage({ type: 'error', id: request.id, message: detail })
    }
  }

  port.on('message', (event) => {
    const raw = event && typeof event === 'object' && 'data' in event ? (event as { data: unknown }).data : event
    queue = queue.then(() => handle(raw), () => handle(raw))
  })
  port.start?.()
}

const parentPort = (process as NodeJS.Process & { parentPort?: SpeakerEmbeddingHostPort }).parentPort
if (parentPort) attachSpeakerEmbeddingHost(parentPort)

export {
  DIARIZATION_V2_KILL_SWITCH,
  annotateOverlaps,
  createOfflineSpeakerDiarizer
} from './speaker-diarization-offline'
