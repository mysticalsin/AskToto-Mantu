/** PCM helpers for the corpus. Noise is synthesized. No recording is read. */

export const SAMPLE_RATE = 16_000
export const MIN_SECONDS = 5
export const MAX_SECONDS = 30

export function assertDuration(seconds, id) {
  if (!Number.isFinite(seconds) || seconds < MIN_SECONDS || seconds > MAX_SECONDS) {
    const shown = Number(seconds).toFixed(2)
    throw new Error(`Clip ${id} is ${shown}s. Each clip must be ${MIN_SECONDS} to ${MAX_SECONDS}s.`)
  }
}

export function pcmFromBuffer(buffer) {
  const byteLength = buffer.length - (buffer.length % 4)
  const samples = new Float32Array(byteLength / 4)
  for (let i = 0; i < samples.length; i += 1) samples[i] = buffer.readFloatLE(i * 4)
  return samples
}

export function bufferFromPcm(samples) {
  const buffer = Buffer.alloc(samples.length * 4)
  for (let i = 0; i < samples.length; i += 1) buffer.writeFloatLE(samples[i], i * 4)
  return buffer
}

export function rms(samples) {
  if (samples.length === 0) return 0
  let sum = 0
  for (const sample of samples) sum += sample * sample
  return Math.sqrt(sum / samples.length)
}

export function peakLimit(samples, peak = 0.98) {
  let max = 0
  for (const sample of samples) max = Math.max(max, Math.abs(sample))
  if (max <= peak || max === 0) return samples
  const gain = peak / max
  const out = new Float32Array(samples.length)
  for (let i = 0; i < samples.length; i += 1) out[i] = samples[i] * gain
  return out
}

export function concatPcm(parts) {
  const length = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Float32Array(length)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

export function silence(seconds) {
  return new Float32Array(Math.max(0, Math.round(seconds * SAMPLE_RATE)))
}

/** Mulberry32. Same seed, same stream. */
export function mulberry32(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Kellet pink noise in -1..1, deterministic for a seed. */
export function pinkNoise(length, seed) {
  const rand = mulberry32(seed)
  const out = new Float32Array(length)
  let b0 = 0
  let b1 = 0
  let b2 = 0
  let b3 = 0
  let b4 = 0
  let b5 = 0
  let b6 = 0
  for (let i = 0; i < length; i += 1) {
    const white = rand() * 2 - 1
    b0 = 0.99886 * b0 + white * 0.0555179
    b1 = 0.99332 * b1 + white * 0.0750759
    b2 = 0.969 * b2 + white * 0.153852
    b3 = 0.8665 * b3 + white * 0.3104856
    b4 = 0.55 * b4 + white * 0.5329522
    b5 = -0.7616 * b5 - white * 0.016898
    out[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362
    b6 = white * 0.115926
  }
  return out
}

/**
 * A bed of brown noise with a slow level wobble. It is not a room recording
 * and it contains no voice.
 */
export function cafeBed(length, seed) {
  const rand = mulberry32(seed)
  const out = new Float32Array(length)
  let brown = 0
  for (let i = 0; i < length; i += 1) {
    const white = rand() * 2 - 1
    brown = (brown + 0.02 * white) / 1.02
    const wobble = 0.65 + 0.35 * Math.sin((2 * Math.PI * i) / (SAMPLE_RATE * 0.7))
    out[i] = brown * 3.5 * wobble
  }
  return out
}

/** Mix noise under speech at an SNR in dB. The ratio is RMS, then a shared peak limit. */
export function mixAtSnr(speech, noise, snrDb) {
  if (speech.length === 0) return speech
  const speechLevel = rms(speech)
  const noiseLevel = rms(noise)
  const target = speechLevel / 10 ** (snrDb / 20)
  const gain = noiseLevel === 0 ? 0 : target / noiseLevel
  const out = new Float32Array(speech.length)
  for (let i = 0; i < speech.length; i += 1) out[i] = speech[i] + noise[i % noise.length] * gain
  return peakLimit(out, 0.98)
}

/** Lift a quiet synthesis take so the product VAD can see it, without changing a take that is already loud. */
export function ensureLevel(samples) {
  const level = rms(samples)
  if (level === 0 || level >= 0.02) return peakLimit(samples, 0.9)
  const gain = 0.05 / level
  const out = new Float32Array(samples.length)
  for (let i = 0; i < samples.length; i += 1) out[i] = samples[i] * gain
  return peakLimit(out, 0.9)
}

export function withEndPadding(speech) {
  return concatPcm([silence(0.25), ensureLevel(speech), silence(0.45)])
}
