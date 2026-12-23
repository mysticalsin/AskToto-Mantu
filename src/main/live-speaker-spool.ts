/**
 * live-speaker-spool.ts — Bounded, in-RAM-only remote PCM spool for post-stop neural re-diarization.
 *
 * Zero added live recording latency:
 * - During a live meeting, every finalized 'them' audio chunk (already 16 kHz mono Float32Array)
 *   is compressed to Int16 (32 KB/s = 1.9 MB/min) and appended in < 0.05 ms.
 * - Hard-capped at 30 minutes (57.6 MB) per session and 2 active sessions; NEVER written to disk.
 * - Immediately wiped on session stop, privacy off-switch, disposal, or app quit.
 * - Right after the meeting stops & saves, the assembled remote PCM runs through PyAnnote 3.0 +
 *   sliding-window CAM++ + NME-SC + VBx HMM in the isolated utility process and realigns every
 *   saved 'them' transcript line onto clean neural speaker clusters.
 */
import { cpus, totalmem } from 'node:os'
import { screenSpeakerEvidence, type ScreenEvidence } from './features/speaker-from-screen/session'
import type { DiarizationSegment } from './speaker-diarization-offline'
import { SPEAKER_SAMPLE_RATE } from './speaker-embedding-protocol'
import { canUpgradeSpeakerLabel, isOverlapSpeakerLabel } from '@shared/speaker-names'
import { AFTER_STOP_SPOOL_MINUTES } from './speaker-after-stop'
import { computeLowResourceProfile, marketedRamGB } from '@shared/device-budget'

const MIN_REDIARIZE_SAMPLES = SPEAKER_SAMPLE_RATE * 4 // Need >= 4s of remote speech to benefit
const CHUNK_GAP_SEC = 0.25 // Short silence separator inserted between distinct captured remote chunks
const CHUNK_GAP_SAMPLES = Math.floor(CHUNK_GAP_SEC * SPEAKER_SAMPLE_RATE)

export interface LiveSpeakerSpoolOptions {
  /** Override max spooled remote audio minutes per session (defaults from hardware tier: 8m on <=4GB, 15m on 8GB, 30m on >8GB). */
  maxMinutes?: number
  /** Override max concurrent sessions held in RAM (defaults from hardware tier: 1 on <=8GB, 2 on >8GB). */
  maxSessions?: number
}

export interface SpooledChunkMeta {
  /** Start time in assembled remote PCM (seconds). */
  startSec: number
  /** End time in assembled remote PCM (seconds). */
  endSec: number
  /** Approximate wall-clock end timestamp (Unix ms) when this chunk arrived. */
  capturedAtMs: number
  /** Duration of this audio chunk (ms). */
  durationMs: number
  /** Set on the last chunk when the session reached its recording limit: later speech was not captured. */
  cut?: boolean
}

/** One meeting's kept remote speech, with what the screen showed while it was recorded. */
export interface SpooledRemote {
  pcm: Float32Array
  timeline: SpooledChunkMeta[]
  screen?: ScreenEvidence
}

interface SessionSpool {
  chunks: Array<{ pcm16: Int16Array; capturedAtMs: number }>
  totalSamples: number
  cut?: boolean
}

export interface LiveSpeakerSpool {
  append: (sessionKey: string, samples: Float32Array, capturedAtMs?: number) => void
  takeForDiarization: (sessionKey: string) => SpooledRemote | null
  clear: (sessionKey?: string) => void
  sizeSamples: (sessionKey: string) => number
}

export function createLiveSpeakerSpool(options: LiveSpeakerSpoolOptions = {}): LiveSpeakerSpool {
  const hw = computeLowResourceProfile(cpus().length, marketedRamGB(totalmem()), process.platform)
  const maxMinutes =
    typeof options.maxMinutes === 'number' && Number.isFinite(options.maxMinutes) && options.maxMinutes > 0
      ? options.maxMinutes
      : hw.ultraLowSpec
        ? AFTER_STOP_SPOOL_MINUTES
        : hw.liveSpoolMaxMinutes
  const maxSessions =
    typeof options.maxSessions === 'number' && Number.isFinite(options.maxSessions) && options.maxSessions >= 1
      ? Math.floor(options.maxSessions)
      : hw.liveSpoolMaxSessions
  const maxSpoolSamples = Math.floor(SPEAKER_SAMPLE_RATE * 60 * maxMinutes)
  const spools = new Map<string, SessionSpool>()

  return {
    append(sessionKey: string, samples: Float32Array, capturedAtMs: number = Date.now()): void {
      if (!sessionKey || !(samples instanceof Float32Array) || samples.length === 0) return
      let spool = spools.get(sessionKey)
      if (!spool) {
        while (spools.size >= maxSessions) {
          const oldestKey = spools.keys().next().value
          if (!oldestKey) break
          spools.delete(oldestKey)
        }
        spool = { chunks: [], totalSamples: 0 }
        spools.set(sessionKey, spool)
      }
      const remaining = maxSpoolSamples - spool.totalSamples
      const takeLen = Math.min(samples.length, remaining)
      if (remaining < SPEAKER_SAMPLE_RATE * 0.25 || takeLen < samples.length) spool.cut = true
      if (remaining < SPEAKER_SAMPLE_RATE * 0.25) return
      const pcm16 = new Int16Array(takeLen)
      for (let i = 0; i < takeLen; i++) {
        const clamped = samples[i] < -1 ? -1 : samples[i] > 1 ? 1 : samples[i]
        pcm16[i] = Math.round(clamped * 32767)
      }
      spool.chunks.push({ pcm16, capturedAtMs })
      spool.totalSamples += takeLen
    },

    takeForDiarization(sessionKey: string): SpooledRemote | null {
      const spool = spools.get(sessionKey)
      spools.delete(sessionKey)
      if (!spool || spool.totalSamples < MIN_REDIARIZE_SAMPLES || spool.chunks.length === 0) {
        return null
      }
      const gapTotal = Math.max(0, spool.chunks.length - 1) * CHUNK_GAP_SAMPLES
      const pcm = new Float32Array(spool.totalSamples + gapTotal)
      const timeline: SpooledChunkMeta[] = []
      let cursor = 0
      const chunks = spool.chunks
      for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i]
        const pcm16 = chunk.pcm16
        const len = pcm16.length
        const startSec = cursor / SPEAKER_SAMPLE_RATE
        for (let s = 0; s < len; s++) {
          pcm[cursor + s] = pcm16[s] / 32768
        }
        cursor += len
        const endSec = cursor / SPEAKER_SAMPLE_RATE
        timeline.push({
          startSec,
          endSec,
          capturedAtMs: chunk.capturedAtMs,
          durationMs: Math.round((len / SPEAKER_SAMPLE_RATE) * 1000)
        })
        // Release each Int16 chunk reference as soon as it is converted so V8 GC can reclaim it early.
        chunks[i] = null as unknown as typeof chunk
        if (i + 1 < chunks.length) cursor += CHUNK_GAP_SAMPLES
      }
      chunks.length = 0
      if (spool.cut && timeline.length > 0) timeline[timeline.length - 1].cut = true
      const screen = screenSpeakerEvidence()
      return screen.events.length > 0 ? { pcm, timeline, screen } : { pcm, timeline }
    },

    clear(sessionKey?: string): void {
      if (sessionKey === undefined) spools.clear()
      else spools.delete(sessionKey)
    },

    sizeSamples(sessionKey: string): number {
      return spools.get(sessionKey)?.totalSamples ?? 0
    }
  }
}

export interface RealignableLine {
  speaker: 'you' | 'them' | 'unknown'
  name?: string
  nameState?: string
  text: string
  t: number
}

/**
 * The diarizer numbers its voices afresh. Give each one the live number most of its lines carried (one number per
 * voice); a voice with no live number gets one that nothing else uses.
 */
function keepLiveNumbers(
  lines: readonly RealignableLine[],
  clusters: readonly (string | null)[],
  retiredLabels: Iterable<string>
): Map<string, string> {
  const liveNumber = (line: RealignableLine): string | null => {
    const name = line.name?.trim() ?? ''
    return /^Speaker \d+$/.test(name) ? name : null
  }
  const votes = new Map<string, { cluster: string; live: string; count: number }>()
  const taken = new Set<string>(retiredLabels)
  lines.forEach((line, index) => {
    const live = liveNumber(line)
    if (live) taken.add(live)
    const cluster = clusters[index]
    if (!live || !cluster) return
    const key = `${cluster}|${live}`
    const vote = votes.get(key) ?? { cluster, live, count: 0 }
    vote.count++
    votes.set(key, vote)
  })
  const byNumber = (a: string, b: string): number => a.localeCompare(b, 'en', { numeric: true })
  const labels = new Map<string, string>()
  const given = new Set<string>()
  const ordered = [...votes.values()].sort(
    (a, b) => b.count - a.count || byNumber(a.cluster, b.cluster) || byNumber(a.live, b.live)
  )
  for (const { cluster, live } of ordered) {
    if (labels.has(cluster) || given.has(live)) continue
    labels.set(cluster, live)
    given.add(live)
  }
  for (const cluster of [...new Set(clusters)].filter((c): c is string => Boolean(c)).sort(byNumber)) {
    if (labels.has(cluster)) continue
    let label = cluster
    for (let n = 1; taken.has(label) || given.has(label); n++) label = `Speaker ${n}`
    labels.set(cluster, label)
    given.add(label)
  }
  return labels
}

/**
 * Re-attribute saved live 'them' transcript lines against clean post-stop neural diarization segments
 * by matching each line's wall-clock timestamp `t` to its corresponding spooled remote chunk.
 * - Preserves user-corrected lines (`nameState === 'corrected-by-user'`).
 * - Preserves 'you' lines untouched.
 * - Never overwrites a real name (screen, roster or person); it only links that name to the neural cluster.
 * - A voice keeps the number most of its lines had live, so a summary written at Stop still points at the same
 *   person. A line the recording does not cover keeps its live number, which no other voice is given.
 * - Carries forward any already-resolved real display name (e.g. from live screen OCR / Teams roster)
 *   as a cluster binding candidate for downstream `resolveClusterDisplayNames`.
 */
export function realignSavedLinesWithDiarization<T extends RealignableLine>(
  lines: readonly T[],
  timeline: readonly SpooledChunkMeta[],
  segments: readonly DiarizationSegment[],
  /** Numbers that meant someone earlier and are no longer on any line (renamed since Stop). */
  retiredLabels: Iterable<string> = []
): {
  lines: T[]
  updatedCount: number
  preservedBindings: Map<string, string>
  /** The number each kept window's voice has on the saved lines, and when the window arrived. */
  voices: { cluster: string; atMs: number }[]
} {
  if (lines.length === 0 || timeline.length === 0 || segments.length === 0) {
    return { lines: lines as T[], updatedCount: 0, preservedBindings: new Map(), voices: [] }
  }

  // Pick dominant diarized speaker for each spooled chunk
  const chunkSpeakers = timeline.map((chunk) => {
    const scores = new Map<string, number>()
    for (const seg of segments) {
      const ov = Math.min(chunk.endSec, seg.endSec) - Math.max(chunk.startSec, seg.startSec)
      if (ov <= 0) continue
      scores.set(seg.speaker, (scores.get(seg.speaker) ?? 0) + ov * (seg.overlap ? 0.85 : 1.0))
    }
    let best: string | null = null
    let bestScore = 0
    for (const [spk, score] of scores) {
      if (score > bestScore) {
        bestScore = score
        best = spk
      }
    }
    return best
  })

  // Track votes linking clean neural clusters ("Speaker N") to any non-anonymous real names already
  // observed live via screen OCR or Teams roster on those exact timestamps.
  const bindingVotes = new Map<string, Map<string, number>>()
  let updatedCount = 0
  const last = timeline[timeline.length - 1]
  const cutAtMs = last.cut ? last.capturedAtMs + 3_000 : Infinity

  // Check if timeline is monotonic by capturedAtMs so we can binary-search [t - 12s, t + 12s] in O(log C).
  let isMonotonic = true
  let maxDurationMs = 0
  for (let i = 0; i < timeline.length; i++) {
    if (timeline[i].durationMs > maxDurationMs) maxDurationMs = timeline[i].durationMs
    if (i > 0 && timeline[i].capturedAtMs < timeline[i - 1].capturedAtMs) isMonotonic = false
  }
  const lowerBound = (targetMs: number): number => {
    let lo = 0
    let hi = timeline.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (timeline[mid].capturedAtMs < targetMs) lo = mid + 1
      else hi = mid
    }
    return lo
  }

  const clusterOf = (line: T): string | null => {
    if (line.speaker !== 'them' || line.nameState === 'corrected-by-user' || line.t > cutAtMs) return null
    // Prefer chunks whose capture window [capturedAtMs - durationMs - 500, capturedAtMs + 3000]
    // encloses line.t; fall back to closest capturedAtMs within 12s.
    let bestChunkIdx = -1
    let bestDist = Infinity
    let matchedInterval = false
    const startIdx = isMonotonic ? lowerBound(line.t - Math.max(12_000, maxDurationMs + 500)) : 0
    const endLimitMs = line.t + Math.max(12_000, maxDurationMs + 500)
    for (let i = startIdx; i < timeline.length; i++) {
      const ch = timeline[i]
      if (isMonotonic && ch.capturedAtMs > endLimitMs) break
      const winStart = ch.capturedAtMs - ch.durationMs - 500
      const winEnd = ch.capturedAtMs + 3_000
      const inWindow = line.t >= winStart && line.t <= winEnd
      const dist = Math.abs(line.t - ch.capturedAtMs)
      if (inWindow && (!matchedInterval || dist < bestDist)) {
        matchedInterval = true
        bestDist = dist
        bestChunkIdx = i
      } else if (!matchedInterval && dist < bestDist) {
        bestDist = dist
        bestChunkIdx = i
      }
    }
    return bestChunkIdx < 0 || bestDist > 12_000 ? null : chunkSpeakers[bestChunkIdx]
  }

  const clusters = lines.map(clusterOf)
  const labels = keepLiveNumbers(lines, clusters, retiredLabels)
  const nextLines = lines.map((line, index) => {
    const cluster = clusters[index]
    const neuralSpeaker = cluster ? labels.get(cluster) : undefined
    if (!neuralSpeaker) return line

    // Remember if live screen OCR / roster already resolved a real human name on this line
    // (never treat "Speaker N", "Unknown speaker N", warming/unavailable notices, or overlap as a real name).
    const existingName = line.name?.trim()
    if (existingName && !canUpgradeSpeakerLabel(existingName) && !isOverlapSpeakerLabel(existingName)) {
      let byName = bindingVotes.get(neuralSpeaker)
      if (!byName) {
        byName = new Map()
        bindingVotes.set(neuralSpeaker, byName)
      }
      byName.set(existingName, (byName.get(existingName) ?? 0) + 1)
      return line
    }

    if (line.name !== neuralSpeaker) updatedCount++
    return { ...line, name: neuralSpeaker }
  })

  const preservedBindings = new Map<string, string>()
  for (const [cluster, counts] of bindingVotes) {
    let bestName: string | null = null
    let bestCount = 0
    for (const [name, cnt] of counts) {
      if (cnt > bestCount) {
        bestCount = cnt
        bestName = name
      }
    }
    if (bestName) preservedBindings.set(cluster, bestName)
  }

  const voices = timeline.flatMap((chunk, index) => {
    const cluster = labels.get(chunkSpeakers[index] ?? '')
    return cluster ? [{ cluster, atMs: chunk.capturedAtMs }] : []
  })
  return { lines: nextLines, updatedCount, preservedBindings, voices }
}
