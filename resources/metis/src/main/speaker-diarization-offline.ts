/**
 * speaker-diarization-offline.ts — post-meeting diarization adapter over sherpa-onnx-node's
 * OfflineSpeakerDiarization (pyannote segmentation + speaker embedding + clustering).
 *
 * Models are never bundled: the caller passes explicit file paths, each checked for existence and, when a
 * SHA-256 is supplied, for a matching checksum before the native runtime is touched. The default sherpa
 * loader is for the native child process only (like speaker-embedding-host.ts); parents inject a loader.
 * Every failure is a closed result, never a throw, so a missing model or a native fault cannot break a save.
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

export type DiarizationResult =
  | { ok: true; segments: DiarizationSegment[] }
  | { ok: false; reason: 'kill-switch' | 'model-missing' | 'checksum-mismatch' | 'error'; segments: [] }

export interface OfflineDiarizerDeps {
  segmentationModelPath: string
  embeddingModelPath: string
  /** Optional pinned digests (hex). A set digest must match or the models are refused. */
  segmentationSha256?: string
  embeddingSha256?: string
  env?: Record<string, string | undefined>
  fileExists?: (path: string) => boolean | Promise<boolean>
  sha256File?: (path: string) => string | Promise<string>
  loadSherpa?: () => any
  logWarn?: (message: string) => void
  /** -1 lets the clustering threshold decide the speaker count. */
  numClusters?: number
  threshold?: number
}

function defaultLoadSherpa(): any {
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

function overlaps(a: DiarizationSegment, b: DiarizationSegment): boolean {
  return a.speaker !== b.speaker && Math.max(a.startSec, b.startSec) < Math.min(a.endSec, b.endSec)
}

/** Sort by start, relabel speakers densely by first appearance, flag strict cross-speaker intersections. */
export function annotateOverlaps(raw: readonly RawDiarizationSegment[]): DiarizationSegment[] {
  const sorted = [...raw].sort((a, b) => a.start - b.start || a.end - b.end || a.speaker - b.speaker)
  const labels = new Map<number, string>()
  const segments = sorted.map((seg) => {
    if (!labels.has(seg.speaker)) labels.set(seg.speaker, `Speaker ${labels.size + 1}`)
    return { startSec: seg.start, endSec: seg.end, speaker: labels.get(seg.speaker) as string, overlap: false }
  })
  for (let i = 0; i < segments.length; i += 1) {
    for (let j = i + 1; j < segments.length && segments[j].startSec < segments[i].endSec; j += 1) {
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
} {
  const env = deps.env ?? process.env
  const fileExists = deps.fileExists ?? defaultFileExists
  const sha256File = deps.sha256File ?? defaultSha256File
  const loadSherpa = deps.loadSherpa ?? defaultLoadSherpa
  const logWarn = deps.logWarn ?? ((message: string) => console.warn(message))
  let engine: { process: (pcm: Float32Array) => RawDiarizationSegment[] } | null = null
  let latched = false

  const refuse = (reason: 'kill-switch' | 'model-missing' | 'checksum-mismatch' | 'error'): DiarizationResult => ({
    ok: false,
    reason,
    segments: []
  })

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

  async function diarize(pcm: Float32Array): Promise<DiarizationResult> {
    if (env[DIARIZATION_V2_KILL_SWITCH] === '1') return refuse('kill-switch')
    if (latched) return refuse('error')
    try {
      if (!engine) {
        const problem = await checkModels()
        if (problem) return refuse(problem)
        const sherpa = loadSherpa()
        engine = new sherpa.OfflineSpeakerDiarization({
          segmentation: { pyannote: { model: deps.segmentationModelPath }, numThreads: 1, provider: 'cpu' },
          embedding: { model: deps.embeddingModelPath, numThreads: 1, provider: 'cpu' },
          clustering: { numClusters: deps.numClusters ?? -1, threshold: deps.threshold ?? 0.5 },
          minDurationOn: 0.2,
          minDurationOff: 0.5
        })
      }
      const raw = (engine as NonNullable<typeof engine>).process(pcm)
      const valid = raw.filter((s) => Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start)
      return { ok: true, segments: annotateOverlaps(valid) }
    } catch (error) {
      latched = true
      logWarn(`[speaker-diarization-offline] disabled: ${error instanceof Error ? error.message : String(error)}`)
      return refuse('error')
    }
  }

  return { diarize }
}
