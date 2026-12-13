/**
 * C1: SHA-256 Verified Speculative Streaming Pre-Decode Coordinator.
 *
 * Buffers 16 kHz mono Float32 PCM in a bounded ring queue while hold-to-talk is active,
 * drains chunks behind a 500 ms tail reserve into an optional speculative decoder, and
 * maintains a running SHA-256 digest over streamed PCM prefix bytes.
 *
 * On finalize, verifies minimum duration (1 s), finite peak ceiling, and exact SHA-256
 * prefix match before decoding only the remaining tail suffix. Any mismatch, overflow,
 * or error fails closed cleanly to full batch decoding.
 */
import { createHash, type Hash } from 'node:crypto'

export const SPECULATIVE_SAMPLE_RATE = 16_000
/** Bounded 4-second 16 kHz mono Float32 ring queue capacity. */
export const MAX_QUEUE_SAMPLES = 64_000
/** Speculative chunk size (~560 ms at 16 kHz). */
export const CHUNK_SAMPLES = 8_960
/** Tail reserve kept behind final-frame jitter (500 ms at 16 kHz). */
export const TAIL_RESERVE_SAMPLES = 8_000
/** Minimum finalized audio length required for speculative fast-path (1 s at 16 kHz). */
export const MIN_SPECULATIVE_SAMPLES = 16_000
/** Maximum allowed finite sample amplitude before failing closed to batch decode. */
export const DEFAULT_MAX_FINITE_PEAK = 2.0

export type SpeculativeFallbackReason =
  | 'queue-overflow'
  | 'decoder-error'
  | 'no-decoder'
  | 'too-short'
  | 'no-streamed-prefix'
  | 'length-mismatch'
  | 'invalid-pcm-peak'
  | 'hash-mismatch'

export type SpeculativeFinishResult =
  | {
      readonly mode: 'speculative'
      readonly text: string
      readonly suffixSamples: number
      readonly streamedSamples: number
      readonly prefixSha256: string
    }
  | {
      readonly mode: 'batch-fallback'
      readonly reason: SpeculativeFallbackReason
    }

export interface SpeculativeDecoder {
  decodePrefixChunk(chunk: Float32Array): Promise<void> | void
  decodeTailAndFinalize(tailPcm: Float32Array): Promise<string> | string
  reset?(): Promise<void> | void
}

export interface SpeculativeStreamOptions {
  readonly decoder?: SpeculativeDecoder
  readonly maxQueueSamples?: number
  readonly chunkSamples?: number
  readonly tailReserveSamples?: number
  readonly minSpeculativeSamples?: number
  readonly maxFinitePeak?: number
  /** Automatically drain ready chunks on push when a decoder is attached (default: true). */
  readonly autoPump?: boolean
}

function pcmByteView(samples: Float32Array): Uint8Array {
  return new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength)
}

export function sha256Float32Prefix(samples: Float32Array): string {
  const hash = createHash('sha256')
  hash.update(pcmByteView(samples))
  return hash.digest('hex')
}

export function hasValidFinitePeak(samples: Float32Array, maxPeak = DEFAULT_MAX_FINITE_PEAK): boolean {
  for (let i = 0; i < samples.length; i += 1) {
    const value = samples[i] as number
    if (!Number.isFinite(value) || Math.abs(value) > maxPeak) return false
  }
  return true
}

export class SpeculativeStreamCoordinator {
  readonly #maxQueueSamples: number
  readonly #chunkSamples: number
  readonly #tailReserveSamples: number
  readonly #minSpeculativeSamples: number
  readonly #maxFinitePeak: number
  readonly #autoPump: boolean
  readonly #ring: Float32Array
  #decoder: SpeculativeDecoder | null
  #head = 0
  #tail = 0
  #size = 0
  #overflowed = false
  #decoderFailed = false
  #finished = false
  #streamedSampleCount = 0
  #prefixHash: Hash = createHash('sha256')
  #drainPromise: Promise<void> | null = null
  #epoch = 0

  constructor(options: SpeculativeStreamOptions = {}) {
    this.#chunkSamples = Math.max(1, options.chunkSamples ?? CHUNK_SAMPLES)
    this.#tailReserveSamples = Math.max(0, options.tailReserveSamples ?? TAIL_RESERVE_SAMPLES)
    const minValidQueue = this.#chunkSamples + this.#tailReserveSamples
    this.#maxQueueSamples = Math.max(minValidQueue, options.maxQueueSamples ?? MAX_QUEUE_SAMPLES)
    this.#minSpeculativeSamples = Math.max(1, options.minSpeculativeSamples ?? MIN_SPECULATIVE_SAMPLES)
    this.#maxFinitePeak = options.maxFinitePeak ?? DEFAULT_MAX_FINITE_PEAK
    this.#autoPump = options.autoPump ?? true
    this.#decoder = options.decoder ?? null
    this.#ring = new Float32Array(this.#maxQueueSamples)
  }

  get overflowed(): boolean {
    return this.#overflowed
  }

  get queuedSamples(): number {
    return this.#size
  }

  get streamedSampleCount(): number {
    return this.#streamedSampleCount
  }

  attachDecoder(decoder: SpeculativeDecoder | null): void {
    this.#decoder = decoder
  }

  reset(): void {
    this.#epoch += 1
    this.#ring.fill(0)
    this.#head = 0
    this.#tail = 0
    this.#size = 0
    this.#overflowed = false
    this.#decoderFailed = false
    this.#finished = false
    this.#streamedSampleCount = 0
    this.#prefixHash = createHash('sha256')
    this.#drainPromise = null
    try {
      void this.#decoder?.reset?.()
    } catch {
      /* fail-open on reset */
    }
  }

  dispose(): void {
    this.#epoch += 1
    this.#finished = true
    this.#drainPromise = null
    this.#clearRing()
    try {
      void this.#decoder?.reset?.()
    } catch {
      /* fail-open on dispose */
    }
    this.#decoder = null
  }

  /**
   * Enqueue 16 kHz mono Float32 samples into the bounded ring buffer.
   * On overflow, drops the queue and fails closed to batch decoding.
   */
  push(samples: Float32Array): boolean {
    if (this.#finished || this.#overflowed) return false
    if (samples.length === 0) return true
    if (this.#size + samples.length > this.#maxQueueSamples) {
      this.#overflowed = true
      this.#clearRing()
      return false
    }
    const cap = this.#maxQueueSamples
    const firstPart = Math.min(samples.length, cap - this.#tail)
    this.#ring.set(samples.subarray(0, firstPart), this.#tail)
    if (firstPart < samples.length) {
      this.#ring.set(samples.subarray(firstPart), 0)
    }
    this.#tail = (this.#tail + samples.length) % cap
    this.#size += samples.length
    if (this.#autoPump && this.#decoder && this.#hasReadyChunk()) {
      this.#scheduleDrain()
    }
    return true
  }

  #hasReadyChunk(): boolean {
    return (
      !this.#overflowed &&
      !this.#decoderFailed &&
      !this.#finished &&
      this.#size >= this.#chunkSamples + this.#tailReserveSamples
    )
  }

  /**
   * Pulls the next ready chunk while preserving `TAIL_RESERVE_SAMPLES` behind jitter.
   * Returns null when not enough buffered samples exist or when overflowed.
   */
  drainNextChunk(): Float32Array | null {
    if (this.#overflowed || this.#finished) return null
    if (this.#size < this.#chunkSamples + this.#tailReserveSamples) return null
    const chunk = new Float32Array(this.#chunkSamples)
    const cap = this.#maxQueueSamples
    const firstPart = Math.min(this.#chunkSamples, cap - this.#head)
    chunk.set(this.#ring.subarray(this.#head, this.#head + firstPart), 0)
    if (firstPart < this.#chunkSamples) {
      chunk.set(this.#ring.subarray(0, this.#chunkSamples - firstPart), firstPart)
    }
    this.#head = (this.#head + this.#chunkSamples) % cap
    this.#size -= this.#chunkSamples
    this.#prefixHash.update(pcmByteView(chunk))
    this.#streamedSampleCount += chunk.length
    return chunk
  }

  /** Drains all currently ready chunks through the attached decoder in order. */
  async pump(): Promise<void> {
    if (!this.#decoder || this.#overflowed || this.#decoderFailed || this.#finished) return
    const callEpoch = this.#epoch
    while (this.#epoch === callEpoch) {
      if (this.#drainPromise) {
        await this.#drainPromise
      }
      if (this.#epoch !== callEpoch || !this.#hasReadyChunk()) break
      this.#scheduleDrain()
      if (!this.#drainPromise) break
    }
  }

  /**
   * Verifies finalized PCM against the streamed SHA-256 prefix digest and finite peak ceiling.
   * Only decodes the tail suffix when verification succeeds; otherwise fails closed to batch decode.
   */
  async finish(finalizedPcm: Float32Array): Promise<SpeculativeFinishResult> {
    const callEpoch = this.#epoch
    this.#finished = true
    if (this.#drainPromise) {
      await this.#drainPromise
    }
    if (this.#epoch !== callEpoch) {
      return { mode: 'batch-fallback', reason: 'no-streamed-prefix' }
    }
    try {
      if (this.#overflowed) return { mode: 'batch-fallback', reason: 'queue-overflow' }
      if (this.#decoderFailed) return { mode: 'batch-fallback', reason: 'decoder-error' }
      if (!this.#decoder) return { mode: 'batch-fallback', reason: 'no-decoder' }
      if (finalizedPcm.length < this.#minSpeculativeSamples) {
        return { mode: 'batch-fallback', reason: 'too-short' }
      }
      if (this.#streamedSampleCount === 0) {
        return { mode: 'batch-fallback', reason: 'no-streamed-prefix' }
      }
      if (this.#streamedSampleCount > finalizedPcm.length) {
        return { mode: 'batch-fallback', reason: 'length-mismatch' }
      }
      if (!hasValidFinitePeak(finalizedPcm, this.#maxFinitePeak)) {
        return { mode: 'batch-fallback', reason: 'invalid-pcm-peak' }
      }

      const streamedDigest = this.#prefixHash.digest('hex')
      const finalizedPrefix = finalizedPcm.subarray(0, this.#streamedSampleCount)
      const finalizedDigest = sha256Float32Prefix(finalizedPrefix)
      if (finalizedDigest !== streamedDigest) {
        return { mode: 'batch-fallback', reason: 'hash-mismatch' }
      }

      const tail = finalizedPcm.subarray(this.#streamedSampleCount)
      const text = await this.#decoder.decodeTailAndFinalize(tail)
      if (this.#epoch !== callEpoch) {
        return { mode: 'batch-fallback', reason: 'no-streamed-prefix' }
      }
      return {
        mode: 'speculative',
        text,
        suffixSamples: tail.length,
        streamedSamples: this.#streamedSampleCount,
        prefixSha256: streamedDigest
      }
    } catch {
      return { mode: 'batch-fallback', reason: 'decoder-error' }
    } finally {
      if (this.#epoch === callEpoch) {
        this.#clearRing()
      }
    }
  }

  #scheduleDrain(): void {
    if (this.#drainPromise || !this.#decoder || this.#overflowed || this.#decoderFailed || this.#finished) return
    const runEpoch = this.#epoch
    const run = async (): Promise<void> => {
      while (
        this.#epoch === runEpoch &&
        !this.#overflowed &&
        !this.#decoderFailed &&
        !this.#finished &&
        this.#decoder
      ) {
        const chunk = this.drainNextChunk()
        if (!chunk) break
        try {
          await this.#decoder.decodePrefixChunk(chunk)
        } catch {
          if (this.#epoch !== runEpoch) return
          this.#decoderFailed = true
          this.#clearRing()
          break
        }
        if (this.#epoch !== runEpoch) return
      }
    }
    const promise = run().finally(() => {
      if (this.#epoch !== runEpoch) return
      if (this.#drainPromise === promise) {
        this.#drainPromise = null
      }
      if (this.#autoPump && this.#decoder && this.#hasReadyChunk()) {
        this.#scheduleDrain()
      }
    })
    this.#drainPromise = promise
  }

  #clearRing(): void {
    this.#ring.fill(0)
    this.#head = 0
    this.#tail = 0
    this.#size = 0
  }
}
