/**
 * Streaming half of the import decoder window (MEETINGS-FR-26): decoded audio arrives batch by batch, is mixed to
 * mono, resampled to 16 kHz with a windowed-sinc filter that keeps its state across batches, and leaves in windows of
 * at most IMPORT_CHUNK_SEC, cut at a pause. Pure code, no DOM: WebCodecs stays in import-decoder.ts.
 */

export type PcmSampleFormat = 'u8' | 's16' | 's24' | 's32' | 'f32'

/** Averages the channels of planar float audio. */
export function mixToMono(planes: Float32Array[]): Float32Array {
  if (planes.length === 1) return planes[0]
  const frames = planes[0]?.length ?? 0
  const out = new Float32Array(frames)
  for (const plane of planes) for (let i = 0; i < frames; i++) out[i] += plane[i]
  const scale = 1 / planes.length
  for (let i = 0; i < frames; i++) out[i] *= scale
  return out
}

/** Interleaved little-endian WAV PCM to mono float in [-1, 1]. */
export function pcmToMono(bytes: Uint8Array, format: PcmSampleFormat, channels: number): Float32Array {
  const width = format === 'u8' ? 1 : format === 's16' ? 2 : format === 's24' ? 3 : 4
  const frames = Math.floor(bytes.length / (width * channels))
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const out = new Float32Array(frames)
  for (let f = 0; f < frames; f++) {
    let sum = 0
    for (let c = 0; c < channels; c++) {
      const o = (f * channels + c) * width
      if (format === 'u8') sum += (bytes[o] - 128) / 128
      else if (format === 's16') sum += view.getInt16(o, true) / 32_768
      else if (format === 's24')
        sum += (((bytes[o] | (bytes[o + 1] << 8) | (bytes[o + 2] << 16)) << 8) >> 8) / 8_388_608
      else if (format === 's32') sum += view.getInt32(o, true) / 2_147_483_648
      else sum += view.getFloat32(o, true)
    }
    out[f] = sum / channels
  }
  return out
}

const ZERO_CROSSINGS = 16
const TABLE_STEPS = 512

/**
 * Band-limited resampler for any rate pair. Output sample n sits at input position n * inRate / outRate; the kernel
 * is a Blackman-windowed sinc low-passed at 90 % of the lower Nyquist, so streaming in pieces gives the same output
 * as resampling the whole signal at once (input before the start and after the end counts as silence).
 */
export class StreamResampler {
  private readonly ratio: number
  private readonly cutoff: number
  private readonly half: number
  private readonly table: Float32Array
  private buffer = new Float32Array(0)
  private bufferStart = 0
  private received = 0
  private nextOut = 0

  constructor(
    readonly inRate: number,
    readonly outRate: number
  ) {
    this.ratio = inRate / outRate
    this.cutoff = Math.min(1, outRate / inRate) * (inRate === outRate ? 1 : 0.9)
    this.half = Math.ceil(ZERO_CROSSINGS / this.cutoff)
    this.table = new Float32Array(this.half * TABLE_STEPS + 2)
    for (let i = 0; i < this.table.length; i++) {
      const x = i / TABLE_STEPS
      if (x >= this.half) continue
      const u = this.cutoff * x
      const sinc = u === 0 ? 1 : Math.sin(Math.PI * u) / (Math.PI * u)
      const w = 0.42 + 0.5 * Math.cos((Math.PI * x) / this.half) + 0.08 * Math.cos((2 * Math.PI * x) / this.half)
      this.table[i] = this.cutoff * sinc * w
    }
  }

  push(input: Float32Array): Float32Array {
    if (input.length) {
      const next = new Float32Array(this.buffer.length + input.length)
      next.set(this.buffer)
      next.set(input, this.buffer.length)
      this.buffer = next
      this.received += input.length
    }
    return this.drain(false)
  }

  /** Emits the tail, treating everything after the last input sample as silence. */
  flush(): Float32Array {
    return this.drain(true)
  }

  private drain(final: boolean): Float32Array {
    if (this.ratio === 1) {
      const out = this.buffer
      this.nextOut += out.length
      this.bufferStart += out.length
      this.buffer = new Float32Array(0)
      return out
    }
    const end = this.bufferStart + this.buffer.length
    const limit = final ? this.received : end
    const out = new Float32Array(Math.max(0, Math.ceil(limit / this.ratio) - this.nextOut + 1))
    let count = 0
    for (;;) {
      const t = this.nextOut * this.ratio
      if (final ? t >= this.received : Math.floor(t) + this.half >= end) break
      const centre = Math.floor(t)
      let acc = 0
      let weight = 0
      for (let k = centre - this.half + 1; k <= centre + this.half; k++) {
        const x = Math.abs(t - k) * TABLE_STEPS
        const i = Math.floor(x)
        const h = this.table[i] + (this.table[i + 1] - this.table[i]) * (x - i)
        weight += h
        const at = k - this.bufferStart
        if (at >= 0 && at < this.buffer.length) acc += this.buffer[at] * h
      }
      out[count++] = weight ? acc / weight : 0
      this.nextOut++
    }
    // Keep only the history the next output still needs.
    const keepFrom = Math.max(this.bufferStart, Math.floor(this.nextOut * this.ratio) - this.half)
    if (keepFrom > this.bufferStart) {
      this.buffer = this.buffer.slice(keepFrom - this.bufferStart)
      this.bufferStart = keepFrom
    }
    return out.slice(0, count)
  }
}

/**
 * Where to end a full window so no sentence is cut in two: the middle of its last pause, else its quietest spot near
 * the end, else (steady sound) the whole window. A recognizer drops the half sentences a fixed clock leaves behind.
 * It reads nothing but the window, so a resumed import cuts at the same places.
 */
export function pauseCut(window: Float32Array): number {
  const step = Math.max(1, Math.floor(window.length / 1200)) // 10 ms of a 12 s window
  const frames = Math.floor(window.length / step)
  const power = new Float64Array(frames)
  let total = 0
  for (let f = 0; f < frames; f++) {
    for (let i = f * step; i < (f + 1) * step; i++) power[f] += window[i] * window[i]
    power[f] /= step
    total += power[f]
  }
  // The live emit floor, as power; lower for a faint recording, whose speech sits under that floor.
  const quiet = Math.min(0.005 ** 2, total / frames / 10)
  const minRun = 30 // 0.3 s: longer than a gap between words
  let end = -1
  for (let f = frames - 1; f >= Math.floor(frames / 4); f--) {
    if (power[f] >= quiet) {
      end = -1
      continue
    }
    if (end < 0) end = f + 1
    if (end - f >= minRun) {
      let start = f
      while (start > 0 && power[start - 1] < quiet) start--
      return Math.max(Math.floor(frames / 4), Math.floor((start + end) / 2)) * step
    }
  }
  let best = -1
  let bestPower = total / frames / 4 // only a real dip, half the window's level, is worth a cut
  for (let f = Math.floor((frames * 3) / 4); f + 10 <= frames; f++) {
    let sum = 0
    for (let i = f; i < f + 10; i++) sum += power[i]
    if (sum / 10 < bestPower) {
      bestPower = sum / 10
      best = f + 5
    }
  }
  return best < 0 ? window.length : best * step
}

/** The `[start, end)` windows ImportChunker would send for a recording that is already whole in memory. */
export function splitAtPauses(samples: Float32Array, chunkLength: number): Array<[number, number]> {
  const parts: Array<[number, number]> = []
  let at = 0
  while (samples.length - at >= chunkLength) {
    const next = at + pauseCut(samples.subarray(at, at + chunkLength))
    parts.push([at, next])
    at = next
  }
  if (at < samples.length || parts.length === 0) parts.push([at, samples.length])
  return parts
}

export interface ImportChunkerOptions {
  outRate: number
  chunkLength: number
  /** Chunks below this index were checkpointed by an earlier attempt: decode them, do not send them. */
  skipThrough: number
  submit(seq: number, samples: Float32Array): Promise<void>
}

/** Mono audio in at any rate, 16 kHz chunks of at most chunkLength out, in order. */
export class ImportChunker {
  private resampler: StreamResampler | null = null
  private pending: Float32Array
  private filled = 0
  private seq = 0

  constructor(private readonly options: ImportChunkerOptions) {
    this.pending = new Float32Array(options.chunkLength)
  }

  async push(mono: Float32Array, sampleRate: number): Promise<void> {
    if (!this.resampler || this.resampler.inRate !== sampleRate) {
      if (this.resampler) await this.append(this.resampler.flush())
      this.resampler = new StreamResampler(sampleRate, this.options.outRate)
    }
    await this.append(this.resampler.push(mono))
  }

  /** Sends the last partial chunk; returns how many chunks the recording has. */
  async finish(): Promise<number> {
    if (this.resampler) await this.append(this.resampler.flush())
    if (this.filled > 0 || this.seq === 0) await this.emit(this.pending.slice(0, this.filled))
    return this.seq
  }

  private async append(samples: Float32Array): Promise<void> {
    let at = 0
    while (at < samples.length) {
      const take = Math.min(samples.length - at, this.options.chunkLength - this.filled)
      this.pending.set(samples.subarray(at, at + take), this.filled)
      this.filled += take
      at += take
      if (this.filled === this.options.chunkLength) {
        const cut = pauseCut(this.pending)
        const chunk = this.pending.slice(0, cut)
        const rest = this.pending.length - cut
        this.pending.copyWithin(0, cut)
        await this.emit(chunk)
        this.filled = rest
      }
    }
  }

  private async emit(chunk: Float32Array): Promise<void> {
    const seq = this.seq++
    this.filled = 0
    if (seq >= this.options.skipThrough) await this.options.submit(seq, chunk)
  }
}
