/**
 * On-device front end for recognition. A quiet or tonal bed is returned unchanged, so clean
 * speech stays byte-identical. A loud noise-like bed is a short overlap-add spectral gate.
 * Speech versus gap comes from the existing batch VAD, with the bed level as a fallback when
 * that VAD latches onto the noise itself.
 */
import { vadWindowsFromPcm, type VadWindow } from './vad'

const SAMPLE_RATE = 16_000
const FLOOR_FRAME = 320
const FFT = 512
const HOP = 256
const MIN_SAMPLES = FLOOR_FRAME * 8
/**
 * Quiet-frame RMS that arms the gate. Measured on the bench VAD windows (the buffers
 * recognition actually sees): the loudest clean window is 0.029 and the quietest 0 dB
 * window is 0.059, so 0.05 sits in that gap. 10 dB windows stay under it.
 */
const HIGH_FLOOR_RMS = 0.05
/** p90/p20. A steady tone is about 1. Speech on a bed, and pink itself, sit above this. */
const SPREAD_MIN = 1.12
const OVERSUB = 1.2
const GAP_GAIN = 0.08
const SPEECH_GAIN = 0.35

export interface NoiseBedReading {
  enabled: boolean
  floorRms: number
  spread: number
}

const QUIET: NoiseBedReading = Object.freeze({ enabled: false, floorRms: 0, spread: 1 })

function assertPcm(samples: Float32Array): void {
  if (!(samples instanceof Float32Array)) {
    throw new TypeError('ASR noise front end expects Float32 PCM.')
  }
  for (let i = 0; i < samples.length; i++) {
    if (!Number.isFinite(samples[i])) throw new Error('ASR noise front end expects finite PCM.')
  }
}

function rmsRange(samples: Float32Array, start: number, end: number): number {
  const stop = Math.min(end, samples.length)
  const n = stop - start
  if (n <= 0) return 0
  let sum = 0
  for (let i = start; i < stop; i++) sum += samples[i] * samples[i]
  return Math.sqrt(sum / n)
}

function fft(re: Float64Array, im: Float64Array, invert: boolean): void {
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      const tr = re[i]
      re[i] = re[j]
      re[j] = tr
      const ti = im[i]
      im[i] = im[j]
      im[j] = ti
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((2 * Math.PI) / len) * (invert ? -1 : 1)
    const wlenRe = Math.cos(ang)
    const wlenIm = Math.sin(ang)
    for (let i = 0; i < n; i += len) {
      let wRe = 1
      let wIm = 0
      const half = len >> 1
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j]
        const uIm = im[i + j]
        const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm
        const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe
        re[i + j] = uRe + vRe
        im[i + j] = uIm + vIm
        re[i + j + half] = uRe - vRe
        im[i + j + half] = uIm - vIm
        const nextRe = wRe * wlenRe - wIm * wlenIm
        wIm = wRe * wlenIm + wIm * wlenRe
        wRe = nextRe
      }
    }
  }
  if (invert) {
    for (let i = 0; i < n; i++) {
      re[i] /= n
      im[i] /= n
    }
  }
}

function hann(n: number): Float64Array {
  const w = new Float64Array(n)
  for (let i = 0; i < n; i++) w[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / n))
  return w
}

/** True when the quiet frames are loud and the buffer is not one steady tone. */
export function measureNoiseBed(samples: Float32Array): NoiseBedReading {
  assertPcm(samples)
  if (samples.length < MIN_SAMPLES) return QUIET
  const frames = Math.floor(samples.length / FLOOR_FRAME)
  if (frames < 8) return QUIET
  const levels = new Float64Array(frames)
  for (let f = 0; f < frames; f++) {
    levels[f] = rmsRange(samples, f * FLOOR_FRAME, (f + 1) * FLOOR_FRAME)
  }
  const order = Array.from(levels, (_, index) => index).sort((a, b) => levels[a] - levels[b])
  const floorRms = levels[order[Math.floor(0.2 * (frames - 1))]]
  const loud = levels[order[Math.floor(0.9 * (frames - 1))]]
  const spread = loud / Math.max(floorRms, 1e-8)
  const enabled = floorRms >= HIGH_FLOOR_RMS && spread >= SPREAD_MIN
  return { enabled, floorRms, spread }
}

function hopPositions(length: number): number[] {
  const positions: number[] = []
  for (let pos = 0; pos + FFT <= length; pos += HOP) positions.push(pos)
  const tail = length - FFT
  if (tail > 0 && (positions.length === 0 || positions[positions.length - 1] !== tail)) positions.push(tail)
  return positions
}

function overlapsSpeech(windows: readonly VadWindow[], pos: number): boolean {
  if (windows.length === 0) return true
  const mid = pos + FFT / 2
  for (const window of windows) {
    if (mid >= window.start && mid < window.end) return true
  }
  return false
}

/**
 * Spectral gate. Each bin's noise level is a low percentile across the window.
 * Overlap-add uses the Hann product, so a gain of 1 reconstructs the input.
 */
function spectralGate(samples: Float32Array, floorRms: number): Float32Array {
  const positions = hopPositions(samples.length)
  const hops = positions.length
  if (hops < 4) return samples
  const hopLevel = new Float64Array(hops)
  for (let h = 0; h < hops; h++) hopLevel[h] = rmsRange(samples, positions[h], positions[h] + FFT)
  const quietest = Array.from(hopLevel, (_, index) => index).sort((a, b) => hopLevel[a] - hopLevel[b])
  const noiseCount = Math.max(3, Math.floor(hops * 0.2))
  const noiseAt = quietest.slice(0, noiseCount)
  const bedLevel = Math.max(floorRms, hopLevel[noiseAt[noiseCount - 1]])
  const windows = vadWindowsFromPcm(samples, SAMPLE_RATE, { maxWindowSec: 30 })
  const window = hann(FFT)
  const bins = FFT / 2 + 1
  const re = new Float64Array(hops * FFT)
  const im = new Float64Array(hops * FFT)
  const workRe = new Float64Array(FFT)
  const workIm = new Float64Array(FFT)
  const column = new Float64Array(hops)
  const noise = new Float64Array(bins)
  for (let h = 0; h < hops; h++) {
    workRe.fill(0)
    workIm.fill(0)
    const pos = positions[h]
    const n = Math.min(FFT, samples.length - pos)
    for (let i = 0; i < n; i++) workRe[i] = samples[pos + i] * window[i]
    fft(workRe, workIm, false)
    re.set(workRe, h * FFT)
    im.set(workIm, h * FFT)
  }
  for (let k = 0; k < bins; k++) {
    for (let h = 0; h < hops; h++) {
      const base = h * FFT
      column[h] = Math.hypot(re[base + k], im[base + k])
    }
    // Low percentile across the window: stationary noise, including under speech.
    column.sort()
    noise[k] = column[Math.floor(0.2 * (hops - 1))]
  }
  const smooth = new Float64Array(bins)
  smooth.fill(1)
  for (let h = 0; h < hops; h++) {
    const base = h * FFT
    const nearBed = hopLevel[h] <= bedLevel * 1.35
    const vadQuiet = windows.length > 0 && !overlapsSpeech(windows, positions[h])
    const minGain = nearBed || vadQuiet ? GAP_GAIN : SPEECH_GAIN
    for (let k = 0; k < bins; k++) {
      const r = re[base + k]
      const i = im[base + k]
      const mag = Math.hypot(r, i)
      const subtracted = mag - noise[k] * OVERSUB
      const rawGain = mag > 1e-8 ? subtracted / mag : minGain
      const gain = Math.min(1, Math.max(minGain, rawGain))
      const rate = gain < smooth[k] ? 0.55 : 0.25
      smooth[k] += (gain - smooth[k]) * rate
      const g = smooth[k]
      re[base + k] = r * g
      im[base + k] = i * g
      if (k > 0 && k < bins - 1) {
        re[base + FFT - k] = re[base + FFT - k] * g
        im[base + FFT - k] = im[base + FFT - k] * g
      }
    }
  }
  const acc = new Float64Array(samples.length)
  const weight = new Float64Array(samples.length)
  for (let h = 0; h < hops; h++) {
    workRe.set(re.subarray(h * FFT, (h + 1) * FFT))
    workIm.set(im.subarray(h * FFT, (h + 1) * FFT))
    fft(workRe, workIm, true)
    const pos = positions[h]
    const n = Math.min(FFT, samples.length - pos)
    for (let i = 0; i < n; i++) {
      const w = window[i]
      acc[pos + i] += workRe[i] * w
      weight[pos + i] += w * w
    }
  }
  const out = new Float32Array(samples.length)
  for (let i = 0; i < samples.length; i++) {
    // The Hann window is ~0 at a frame edge. Dividing there amplifies roundoff, so those
    // samples keep the input. Interior hops overlap and the ratio is stable.
    const sample = weight[i] >= 0.05 ? acc[i] / weight[i] : samples[i]
    if (!Number.isFinite(sample) || Math.abs(sample) > 1.5) return samples
    out[i] = sample
  }
  return out
}

/** Quiet input comes back as the same buffer. A high noise-like bed is gated. */
export function applyAsrNoiseFront(samples: Float32Array): Float32Array {
  const bed = measureNoiseBed(samples)
  if (!bed.enabled) return samples
  return spectralGate(samples, bed.floorRms)
}
