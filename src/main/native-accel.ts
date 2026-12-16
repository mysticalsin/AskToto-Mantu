/**
 * Lazy loader for Rust N-API compute accelerators compiled into `ocr-core.<platform>-<arch>.node`.
 *
 * Returns `null` when the prebuilt native addon is unavailable (unsupported platform/arch or
 * stripped test harness) so every caller falls back seamlessly to the TypeScript reference.
 */
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ocrAddonFileName, ocrRustTargetSupported } from '@shared/ocr-engine'

export interface NativeRecallCandidate {
  textNorm: string
  subjectNorm: string
  date: string
}

export interface NativeRecallScore {
  score: number
  distinctCoverage: number
  coverageBucket: number
  subjectHit: boolean
  temporalHit: boolean
}

export interface NativePcm16Stats {
  rms: number
  peak: number
  zeroCrossings: number
  sampleCount: number
}

interface NativeAccelAddon {
  scoreRecallBatch?: (
    candidates: NativeRecallCandidate[],
    rawTokens: string[],
    temporalStart: string | null,
    temporalEnd: string | null,
    nowMs: number
  ) => NativeRecallScore[]
  scoreRecallBatchPacked?: (
    packedCandidates: string,
    rawTokens: string[],
    temporalStart: string | null,
    temporalEnd: string | null,
    nowMs: number
  ) => Buffer
  editDistanceAtMost?: (a: string, b: string, maxDist: number) => boolean
  analyzePcm16?: (pcm: Buffer) => NativePcm16Stats
  pcm16ToFloat32?: (pcm: Buffer) => Buffer
}

const requireNative = createRequire(import.meta.url)
const here = dirname(fileURLToPath(import.meta.url))

let cached: NativeAccelAddon | null | undefined

function candidateRoots(): string[] {
  return [
    process.resourcesPath ? join(process.resourcesPath, 'ocr-core') : '',
    join(here, '..', '..', 'native', 'ocr-core', 'prebuilt'),
    join(here, '..', '..', 'resources', 'ocr-core'),
    join(process.cwd(), 'native', 'ocr-core', 'prebuilt')
  ]
}

export function loadNativeAccel(): NativeAccelAddon | null {
  if (cached !== undefined) return cached
  if (!ocrRustTargetSupported(process.platform, process.arch)) {
    cached = null
    return null
  }
  const name = ocrAddonFileName(process.platform, process.arch)
  for (const root of candidateRoots()) {
    if (!root) continue
    try {
      const mod = requireNative(join(root, name)) as NativeAccelAddon
      if (mod && typeof mod.scoreRecallBatch === 'function') {
        cached = mod
        return mod
      }
    } catch {
      // Try next root; caller falls back to JS cleanly.
    }
  }
  cached = null
  return null
}

export function scoreRecallBatchNative(
  candidates: NativeRecallCandidate[],
  rawTokens: readonly string[],
  temporalWindow: { start: string; end: string } | null,
  nowMs: number
): NativeRecallScore[] | null {
  const addon = loadNativeAccel()
  if (!addon) return null
  const tokens = Array.isArray(rawTokens) ? (rawTokens as string[]) : [...rawTokens]
  if (addon.scoreRecallBatchPacked) {
    const packed = candidates
      .map(
        (c) =>
          `${c.textNorm.replace(/[\x1e\x1f]/g, ' ')}\x1f${c.subjectNorm.replace(/[\x1e\x1f]/g, ' ')}\x1f${c.date.replace(/[\x1e\x1f]/g, '')}`
      )
      .join('\x1e')
    const buf = addon.scoreRecallBatchPacked(
      packed,
      tokens,
      temporalWindow?.start ?? null,
      temporalWindow?.end ?? null,
      nowMs
    )
    const view = new Float64Array(buf.buffer, buf.byteOffset, buf.byteLength / 8)
    const out: NativeRecallScore[] = new Array(candidates.length)
    for (let i = 0; i < candidates.length; i++) {
      const base = i * 4
      const flags = view[base + 3]!
      out[i] = {
        score: view[base]!,
        distinctCoverage: view[base + 1]!,
        coverageBucket: view[base + 2]!,
        subjectHit: (flags & 1) !== 0,
        temporalHit: (flags & 2) !== 0
      }
    }
    return out
  }
  if (!addon.scoreRecallBatch) return null
  return addon.scoreRecallBatch(
    candidates,
    tokens,
    temporalWindow?.start ?? null,
    temporalWindow?.end ?? null,
    nowMs
  )
}

export function analyzePcm16Native(pcm: Buffer): NativePcm16Stats | null {
  const addon = loadNativeAccel()
  if (!addon?.analyzePcm16) return null
  return addon.analyzePcm16(pcm)
}

export function pcm16ToFloat32Native(pcm: Buffer): Float32Array | null {
  const addon = loadNativeAccel()
  if (!addon?.pcm16ToFloat32) return null
  const out = addon.pcm16ToFloat32(pcm)
  return new Float32Array(out.buffer, out.byteOffset, out.byteLength / 4)
}
