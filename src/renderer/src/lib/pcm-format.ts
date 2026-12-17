/**
 * Streaming, allocation-free mono PCM conversion for the realtime capture path.
 *
 * AudioContext's requested sample rate is only a preference. Bluetooth hands-free
 * and communications devices often run at 8, 11.025 or 12 kHz. The worklet converts
 * every integer rate from 8 kHz through 192 kHz, including upsampling, before frames
 * reach the 16 kHz VAD and ASR pipeline.
 *
 * The filter is a Kaiser-windowed sinc evaluated at each 16 kHz output instant from a
 * precomputed, linearly interpolated kernel table, so any integer ratio works with fixed
 * memory. Cutoff is 7.3 kHz when downsampling and 0.45 x source rate when upsampling.
 * Output k sits a constant `delay` source samples in the past (history starts as silence),
 * so each call writes exactly the cumulative floor(samples * 16000 / sourceRate) outputs the
 * old box filter did, for any render-quantum size, with integer accumulators and no drift.
 *
 * Coefficient bank: at each emission the integer accumulator only takes sourceRate + p * g for
 * p in [0, 16000 / g), g = gcd(sourceRate, 16000), so there are only that many distinct kernel
 * phases (48 kHz: 1, 44.1 kHz: 160, 8 kHz: 2). When phases x taps fits `maxBankCoefficients`, the
 * constructor evaluates the interpolated kernel once per phase and tap, with the very same
 * expressions, into a flat table, and write() runs a plain dot product over it. Same coefficients
 * and same summation order make the output bit-identical to the interpolated path, which remains
 * the fallback for ratios with too many phases (and is forced by `maxBankCoefficients = 0`).
 * Nothing is allocated after construction. The numeric bounds below are literals on
 * purpose: this class is stringified into the worklet, which cannot see outer names.
 */
export class Pcm16kResampler {
  readonly valid: boolean
  private readonly sourceRate: number
  private readonly targetRate: number
  private readonly table: Float64Array
  private readonly ring: Float64Array
  private readonly mask: number
  private readonly delay: number
  private readonly halfWidth: number
  private readonly tableScale: number
  private readonly gcd: number
  private readonly stride: number
  private readonly bankFirst: Int32Array
  private readonly bankCount: Int32Array
  private readonly bank: Float64Array
  private writeAt: number
  private accum: number

  constructor(sourceSampleRate: number, targetSampleRate = 16000, maxBankCoefficients = 16384) {
    this.sourceRate = sourceSampleRate
    this.targetRate = targetSampleRate
    this.valid =
      Number.isInteger(sourceSampleRate) &&
      Number.isInteger(targetSampleRate) &&
      targetSampleRate === 16000 &&
      sourceSampleRate >= 8000 &&
      sourceSampleRate <= 192000
    this.writeAt = 0
    this.accum = 0
    this.delay = 0
    this.halfWidth = 0
    this.tableScale = 0
    this.mask = 0
    this.gcd = 1
    this.stride = 0
    this.bankFirst = new Int32Array(0)
    this.bankCount = new Int32Array(0)
    this.bank = new Float64Array(0)
    this.table = new Float64Array(0)
    this.ring = new Float64Array(0)
    if (!this.valid || sourceSampleRate === targetSampleRate) return

    // Kernel: 12 zero crossings per side, 256 table points per crossing, Kaiser beta 7.
    const crossings = 12
    const perCrossing = 256
    const beta = 7
    // Cutoff as cycles per source sample.
    const cutoff = sourceSampleRate > targetSampleRate ? 7300 / sourceSampleRate : 0.45
    const halfWidth = crossings / (2 * cutoff)
    const size = crossings * perCrossing
    const table = new Float64Array(size + 2)
    const bessel = (x: number): number => {
      let term = 1
      let total = 1
      for (let k = 1; k < 60; k++) {
        term *= (x / (2 * k)) * (x / (2 * k))
        total += term
      }
      return total
    }
    const norm = bessel(beta)
    let area = 0
    for (let i = 0; i < size; i++) {
      const u = i / perCrossing
      const ratio = i / size
      const sinc = i === 0 ? 1 : Math.sin(Math.PI * u) / (Math.PI * u)
      table[i] = (sinc * bessel(beta * Math.sqrt(1 - ratio * ratio))) / norm
      area += i === 0 ? table[i] / 2 : table[i]
    }
    // Unit DC gain: the kernel integrates to 1 over source samples (one-sided trapezoid, doubled).
    const gain = (cutoff * perCrossing) / area
    for (let i = 0; i < size; i++) table[i] *= gain
    this.table = table
    this.halfWidth = halfWidth
    this.delay = Math.ceil(halfWidth)
    this.tableScale = 2 * cutoff * perCrossing
    let ringSize = 16
    while (ringSize < 2 * this.delay + Math.ceil(sourceSampleRate / targetSampleRate) + 4) ringSize *= 2
    this.ring = new Float64Array(ringSize)
    this.mask = ringSize - 1

    // Polyphase bank (see header). Euclid for g; phases = 16000 / g.
    let a = sourceSampleRate
    let b = targetSampleRate
    while (b !== 0) {
      const t = a % b
      a = b
      b = t
    }
    const phases = targetSampleRate / a
    const delay = this.delay
    let stride = 0
    for (let p = 0; p < phases; p++) {
      const centre = delay - 1 + (sourceSampleRate + p * a) / targetSampleRate
      let first = Math.ceil(centre - halfWidth)
      if (first < 0) first = 0
      const count = Math.floor(centre + halfWidth) - first + 1
      if (count > stride) stride = count
    }
    if (stride < 1 || phases * stride > maxBankCoefficients) return
    const bankFirst = new Int32Array(phases)
    const bankCount = new Int32Array(phases)
    const bank = new Float64Array(phases * stride)
    for (let p = 0; p < phases; p++) {
      const centre = delay - 1 + (sourceSampleRate + p * a) / targetSampleRate
      let first = Math.ceil(centre - halfWidth)
      if (first < 0) first = 0
      const last = Math.floor(centre + halfWidth)
      bankFirst[p] = first
      bankCount[p] = last - first + 1
      for (let age = first; age <= last; age++) {
        const position = Math.abs(centre - age) * this.tableScale
        const index = position | 0
        const low = table[index]
        bank[p * stride + age - first] = low + (table[index + 1] - low) * (position - index)
      }
    }
    this.gcd = a
    this.stride = stride
    this.bankFirst = bankFirst
    this.bankCount = bankCount
    this.bank = bank
  }

  /** Writes complete 16 kHz samples into a caller-owned buffer; malformed input writes nothing. */
  write(input: Float32Array, output: Float32Array): number {
    if (!this.valid || !(input instanceof Float32Array) || !(output instanceof Float32Array)) return 0
    const length = input.length
    for (let i = 0; i < length; i++) if (!Number.isFinite(input[i])) return 0

    if (this.sourceRate === this.targetRate) {
      if (output.length < length) return 0
      output.set(input)
      return length
    }

    const sourceRate = this.sourceRate
    const targetRate = this.targetRate
    const required = Math.floor((this.accum + length * targetRate) / sourceRate)
    if (output.length < required) return 0

    const ring = this.ring
    const table = this.table
    const mask = this.mask
    const delay = this.delay
    const halfWidth = this.halfWidth
    const tableScale = this.tableScale
    const stride = this.stride
    const gcd = this.gcd
    const bank = this.bank
    const bankFirst = this.bankFirst
    const bankCount = this.bankCount
    let writeAt = this.writeAt
    let accum = this.accum
    let written = 0
    for (let i = 0; i < length; i++) {
      ring[writeAt] = input[i]
      writeAt = (writeAt + 1) & mask
      accum += targetRate
      while (accum >= sourceRate) {
        if (stride > 0) {
          const phase = (accum - sourceRate) / gcd
          const first = bankFirst[phase]
          const count = bankCount[phase]
          const base = phase * stride
          let acc = 0
          for (let k = 0; k < count; k++) acc += ring[(writeAt - 1 - first - k) & mask] * bank[base + k]
          output[written++] = acc
          accum -= sourceRate
          continue
        }
        // Output instant as an age behind the newest sample, pushed back by the constant group delay.
        const centre = delay - 1 + accum / targetRate
        let first = Math.ceil(centre - halfWidth)
        if (first < 0) first = 0
        const last = Math.floor(centre + halfWidth)
        let sum = 0
        for (let age = first; age <= last; age++) {
          const position = Math.abs(centre - age) * tableScale
          const index = position | 0
          const low = table[index]
          sum += ring[(writeAt - 1 - age) & mask] * (low + (table[index + 1] - low) * (position - index))
        }
        output[written++] = sum
        accum -= sourceRate
      }
    }
    this.writeAt = writeAt
    this.accum = accum
    return written
  }
}

// The AudioWorklet is built from a Blob and cannot import the renderer module.
// Keep its implementation derived from this tested class rather than copying it.
export const PCM_16K_RESAMPLER_SRC = Pcm16kResampler.toString()
