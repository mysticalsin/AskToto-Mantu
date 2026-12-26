/**
 * Pause splits for one dictation hold. Energy comes from `makeVad` (no new RMS thresholds). A segment is
 * ready when that VAD has seen 2s of speech and then 0.5s of trailing quiet. The cut is the middle of the
 * pause. Shipping stays off until fixture parity says the joined text matches one whole-utterance decode.
 */
import { makeVad } from '@shared/vad'

const RATE = 16_000
const PAUSE_SAMPLES = Math.round(RATE * 0.5)
const SPEECH_SAMPLES = RATE * 2

/** Off until every dictation fixture matches a single decode. Accuracy does not drop. */
export const DICTATION_PRE_DECODE_ENABLED = false

export interface PreDecodeCut {
  readonly start: number
  readonly end: number
}

interface Frame {
  rms: number
  n: number
}

function rmsOf(samples: Float32Array): number {
  if (samples.length === 0) return 0
  let sum = 0
  for (let i = 0; i < samples.length; i++) {
    const sample = samples[i] ?? 0
    if (!Number.isFinite(sample)) continue
    sum += sample * sample
  }
  return Math.sqrt(sum / samples.length)
}

function totalOf(frames: readonly Frame[]): number {
  let total = 0
  for (const frame of frames) total += frame.n
  return total
}

function ends(frames: readonly Frame[], extra: number): boolean {
  const vad = makeVad()
  let hit = false
  for (const frame of frames) hit = vad.step(frame.rms, frame.n)
  if (extra > 0) hit = vad.step(0, extra)
  return hit
}

/** Extra quiet samples makeVad still needs, or null when the buffer never had enough speech to end. */
function extraSilence(frames: readonly Frame[]): number | null {
  // A second of added quiet is past makeVad's endpoint. The bound is a search limit, not an RMS cut.
  if (!ends(frames, RATE)) return null
  let lo = 0
  let hi = RATE
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (ends(frames, mid)) hi = mid
    else lo = mid + 1
  }
  return lo
}

function trailingSilence(frames: readonly Frame[]): number {
  if (extraSilence(frames) === null) return 0
  let silence = 0
  for (let i = frames.length - 1; i >= 0; i--) {
    const frame = frames[i]
    if (!frame) break
    const prefixExtra = extraSilence(frames.slice(0, i))
    const frameExtra = extraSilence(frames.slice(0, i + 1))
    if (prefixExtra === null || frameExtra === null) break
    const quiet = frameExtra < prefixExtra || (frameExtra === 0 && prefixExtra === 0)
    if (!quiet) break
    silence += frame.n
  }
  return Math.min(totalOf(frames), silence)
}

function coldSpeech(rms: number, n: number): boolean {
  const vad = makeVad()
  vad.step(rms, n)
  return vad.hasSpeech()
}

function suffixFrom(frames: readonly Frame[], rel: number): Frame[] {
  const out: Frame[] = []
  let at = 0
  for (const frame of frames) {
    const next = at + frame.n
    if (next <= rel) {
      at = next
      continue
    }
    out.push(at >= rel ? frame : { rms: frame.rms, n: next - rel })
    at = next
  }
  return out
}

export function joinDictationSegments(parts: readonly string[]): string {
  return parts
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .join(' ')
}

export function createPreDecodeCursor(): {
  note(samples: Float32Array): PreDecodeCut | null
  reset(): void
} {
  let frames: Frame[] = []
  let origin = 0
  let speech = 0
  let seenSpeech = false
  let prevTrailing = 0

  const clear = (): void => {
    frames = []
    origin = 0
    speech = 0
    seenSpeech = false
    prevTrailing = 0
  }

  return {
    reset: clear,
    note(samples: Float32Array): PreDecodeCut | null {
      if (samples.length === 0) return null
      const frame = { rms: rmsOf(samples), n: samples.length }
      frames.push(frame)
      const trailing = trailingSilence(frames)
      const grew = trailing - prevTrailing
      if (grew < frame.n / 2) {
        if (!seenSpeech) {
          if (coldSpeech(frame.rms, frame.n)) {
            seenSpeech = true
            speech += frame.n
          }
        } else {
          speech += frame.n
        }
      }
      prevTrailing = trailing
      if (trailing < PAUSE_SAMPLES || speech < SPEECH_SAMPLES) return null
      const total = totalOf(frames)
      const rel = total - Math.ceil(trailing / 2)
      if (!(rel > 0) || rel >= total) return null
      const cut = { start: origin, end: origin + rel }
      frames = suffixFrom(frames, rel)
      origin = cut.end
      speech = 0
      seenSpeech = false
      prevTrailing = trailingSilence(frames)
      return cut
    }
  }
}
