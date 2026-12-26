/**
 * The audio of one standalone dictation turn, in memory only. Pure.
 *
 * Frames arrive from the HUD as 16 kHz mono floats, numbered from zero. The buffer accepts them in order, refuses
 * a gap or a repeat, zeroes a non-finite sample so one glitch cannot drop the rest of the turn, stops at the turn
 * cap, and on seal hands back one contiguous buffer. It never writes to disk and zeroes itself on dispose, so a
 * cancelled turn leaves no audio behind.
 */
import { HUD_SAMPLE_RATE } from '@shared/dictation-hud'

/** Shorter than this is a key bump, not speech: nothing is recognized. */
export const MIN_SPEECH_MS = 200

export type PcmPushResult = 'ok' | 'invalid' | 'full'

export type PcmSealResult =
  | { readonly ok: true; readonly pcm: Float32Array; readonly durationMs: number }
  | { readonly ok: false; readonly reason: 'incomplete' | 'too_short' }

export class PcmTurnBuffer {
  readonly #chunks: Float32Array[] = []
  readonly #maxSamples: number
  #total = 0
  #next = 0
  #full = false
  #disposed = false

  constructor(maxSamples: number) {
    this.#maxSamples = Math.max(1, Math.floor(maxSamples))
  }

  push(sequence: number, samples: Float32Array): PcmPushResult {
    if (this.#disposed || !Number.isInteger(sequence) || sequence < 0) return 'invalid'
    if (this.#full) return sequence >= this.#next ? this.#advance(sequence) : 'invalid'
    if (sequence !== this.#next) return 'invalid'
    // One bad sample used to reject the whole frame without advancing the sequence, so every later frame looked
    // like a gap and the seal threw the utterance away. The sample is silence; the words around it stay.
    const clean = samples.slice()
    for (let i = 0; i < clean.length; i++) if (!Number.isFinite(clean[i])) clean[i] = 0
    this.#next += 1
    const room = this.#maxSamples - this.#total
    if (clean.length > room) {
      if (room > 0) this.#chunks.push(clean.slice(0, room))
      this.#total = this.#maxSamples
      this.#full = true
      return 'full'
    }
    this.#chunks.push(clean)
    this.#total += clean.length
    return 'ok'
  }

  /** After the cap, later frames are counted (so the seal's frame count still matches) and dropped. */
  #advance(sequence: number): PcmPushResult {
    this.#next = sequence + 1
    return 'full'
  }

  seal(expectedFrames: number): PcmSealResult {
    if (this.#disposed || this.#total === 0) return { ok: false, reason: 'too_short' }
    if (this.#next < expectedFrames) return { ok: false, reason: 'incomplete' }
    const durationMs = Math.round((this.#total / HUD_SAMPLE_RATE) * 1000)
    if (durationMs < MIN_SPEECH_MS) return { ok: false, reason: 'too_short' }
    const pcm = new Float32Array(this.#total)
    let offset = 0
    for (const chunk of this.#chunks) {
      pcm.set(chunk, offset)
      offset += chunk.length
    }
    return { ok: true, pcm, durationMs }
  }

  get samples(): number {
    return this.#total
  }

  /** A copy of [start, end). The turn keeps its samples. Empty when disposed or the range is empty. */
  copy(start: number, end: number): Float32Array {
    if (this.#disposed) return new Float32Array(0)
    const from = Math.max(0, Math.floor(start))
    const to = Math.min(this.#total, Math.floor(end))
    if (!(to > from)) return new Float32Array(0)
    const out = new Float32Array(to - from)
    let pos = 0
    let offset = 0
    for (const chunk of this.#chunks) {
      const chunkEnd = pos + chunk.length
      if (chunkEnd > from && pos < to) {
        const sliceFrom = Math.max(0, from - pos)
        const sliceTo = Math.min(chunk.length, to - pos)
        out.set(chunk.subarray(sliceFrom, sliceTo), offset)
        offset += sliceTo - sliceFrom
      }
      pos = chunkEnd
      if (pos >= to) break
    }
    return out
  }

  /** Zero and release every chunk. Idempotent. */
  dispose(): void {
    for (const chunk of this.#chunks) chunk.fill(0)
    this.#chunks.length = 0
    this.#total = 0
    this.#disposed = true
  }
}
