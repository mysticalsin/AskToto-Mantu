/**
 * speaker-diarization-offline.ts — post-meeting diarization over the native offline engine.
 *
 * Models are never bundled. The caller passes file paths. Each path must exist, and a supplied
 * SHA-256 must match, before the native runtime is touched. The default loader is for the child
 * process only; parents inject a loader. Every failure is a closed result, never a throw, so a
 * missing model or a native fault cannot break a save.
 */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'

export const DIARIZATION_V2_KILL_SWITCH = 'METIS_DIARIZATION_V2_OFF'

export interface RawDiarizationSegment {
  start: number
  end: number
  speaker: number
}

export interface DiarizationSegment {
  startSec: number
  endSec: number
  /** Dense 1-based label by first appearance in start order. */
  speaker: string
  /** True when a different speaker's interval strictly intersects this one. */
  overlap: boolean
}

export type DiarizationFailure = 'kill-switch' | 'model-missing' | 'checksum-mismatch' | 'error'

export type DiarizationResult =
  | { ok: true; segments: DiarizationSegment[] }
  | { ok: false; reason: DiarizationFailure; segments: [] }

export interface OfflineDiarizerDeps {
  segmentationModelPath: string
  embeddingModelPath: string
  /** Optional pinned digests (hex). A set digest must match or the models are refused. */
  segmentationSha256?: string
  embeddingSha256?: string
  env?: Record<string, string | undefined>
  fileExists?: (path: string) => boolean | Promise<boolean>
  sha256File?: (path: string) => string | Promise<string>
  loadSherpa?: () => unknown
  logWarn?: (message: string) => void
  /** -1 lets the clustering threshold decide the speaker count. */
  numClusters?: number
  threshold?: number
}

interface DiarizationEngine {
  process: (pcm: Float32Array) => RawDiarizationSegment[] | null
}

function defaultLoadSherpa(): unknown {
  // Child-process only: this entry owns the native addon.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('sherpa-onnx-node')
}

async function defaultFileExists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile()
  } catch {
    return false
  }
}

function defaultSha256File(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    createReadStream(path)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex')))
  })
}

function validSegment(segment: RawDiarizationSegment | null | undefined): segment is RawDiarizationSegment {
  return (
    !!segment &&
    Number.isFinite(segment.start) &&
    Number.isFinite(segment.end) &&
    Number.isFinite(segment.speaker) &&
    segment.end > segment.start
  )
}

function overlaps(a: DiarizationSegment, b: DiarizationSegment): boolean {
  return a.speaker !== b.speaker && Math.max(a.startSec, b.startSec) < Math.min(a.endSec, b.endSec)
}

/** Sort by start, relabel speakers densely by first appearance, flag strict cross-speaker intersections. */
export function annotateOverlaps(raw: readonly RawDiarizationSegment[]): DiarizationSegment[] {
  const sorted = [...raw].sort((a, b) => a.start - b.start || a.end - b.end || a.speaker - b.speaker)
  const labels = new Map<number, string>()
  const segments = sorted.map((seg) => {
    if (!labels.has(seg.speaker)) labels.set(seg.speaker, `Speaker ${labels.size + 1}`)
    const speaker = labels.get(seg.speaker) as string
    return { startSec: seg.start, endSec: seg.end, speaker, overlap: false }
  })
  for (let i = 0; i < segments.length; i += 1) {
    const end = segments[i].endSec
    for (let j = i + 1; j < segments.length && segments[j].startSec < end; j += 1) {
      if (overlaps(segments[i], segments[j])) {
        segments[i].overlap = true
        segments[j].overlap = true
      }
    }
  }
  return segments
}

function digestsMatch(expected: string | undefined, actual: string): boolean {
  return !expected || expected.toLowerCase() === actual.toLowerCase()
}

export function createOfflineSpeakerDiarizer(deps: OfflineDiarizerDeps): {
  diarize: (pcm: Float32Array) => Promise<DiarizationResult>
  free: () => void
} {
  const env = deps.env ?? process.env
  const fileExists = deps.fileExists ?? defaultFileExists
  const sha256File = deps.sha256File ?? defaultSha256File
  const loadSherpa = deps.loadSherpa ?? defaultLoadSherpa
  const logWarn = deps.logWarn ?? ((message: string) => console.warn(message))
  let engine: DiarizationEngine | null = null
  let latched = false
  let chain: Promise<void> = Promise.resolve()

  const refuse = (reason: DiarizationFailure): DiarizationResult => ({
    ok: false,
    reason,
    segments: []
  })

  function runExclusive<T>(task: () => Promise<T>): Promise<T> {
    const result = chain.then(task, task)
    chain = result.then(
      () => undefined,
      () => undefined
    )
    return result
  }

  async function checkModels(): Promise<'model-missing' | 'checksum-mismatch' | null> {
    const models: [string, string | undefined][] = [
      [deps.segmentationModelPath, deps.segmentationSha256],
      [deps.embeddingModelPath, deps.embeddingSha256]
    ]
    for (const [path] of models) if (!path || !(await fileExists(path))) return 'model-missing'
    for (const [path, expected] of models) {
      if (expected && !digestsMatch(expected, await sha256File(path))) return 'checksum-mismatch'
    }
    return null
  }

  function failureText(error: unknown): string {
    return error instanceof Error ? error.message : 'diarization failed'
  }

  function disable(error: unknown): DiarizationResult {
    latched = true
    engine = null
    logWarn(`[speaker-diarization-offline] disabled: ${failureText(error)}`)
    return refuse('error')
  }

  async function openEngine(): Promise<DiarizationResult | null> {
    let problem: 'model-missing' | 'checksum-mismatch' | null
    try {
      problem = await checkModels()
    } catch {
      logWarn('[speaker-diarization-offline] model read failed')
      return refuse('error')
    }
    if (problem) return refuse(problem)
    try {
      const sherpa = loadSherpa() as {
        OfflineSpeakerDiarization: new (config: unknown) => DiarizationEngine
      }
      engine = new sherpa.OfflineSpeakerDiarization({
        segmentation: { pyannote: { model: deps.segmentationModelPath }, numThreads: 1, provider: 'cpu' },
        embedding: { model: deps.embeddingModelPath, numThreads: 1, provider: 'cpu' },
        clustering: { numClusters: deps.numClusters ?? -1, threshold: deps.threshold ?? 0.5 },
        minDurationOn: 0.2,
        minDurationOff: 0.5
      })
      return null
    } catch (error) {
      return disable(error)
    }
  }

  async function diarizeLocked(pcm: Float32Array): Promise<DiarizationResult> {
    if (latched) return refuse('error')
    if (!engine) {
      const blocked = await openEngine()
      if (blocked) return blocked
    }
    if (!engine) return disable(new Error('diarization engine missing'))
    try {
      const raw = engine.process(pcm)
      if (!Array.isArray(raw)) throw new Error('diarization returned no segments')
      return { ok: true, segments: annotateOverlaps(raw.filter(validSegment)) }
    } catch (error) {
      return disable(error)
    }
  }

  async function diarize(pcm: Float32Array): Promise<DiarizationResult> {
    if (env[DIARIZATION_V2_KILL_SWITCH] === '1') return refuse('kill-switch')
    if (latched) return refuse('error')
    if (!(pcm instanceof Float32Array)) return refuse('error')
    if (pcm.length === 0) return { ok: true, segments: [] }
    return runExclusive(() => diarizeLocked(pcm))
  }

  function free(): void {
    try {
      ;(engine as { free?: () => void } | null)?.free?.()
    } catch {
      // Best-effort native release
    }
    engine = null
  }

  return { diarize, free }
}
