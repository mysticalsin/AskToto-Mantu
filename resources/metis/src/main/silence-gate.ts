/**
 * silence-gate.ts: a pure check for an all-quiet PCM chunk, so the offline transcription path can skip a
 * chunk that holds no speech instead of paying for a decode that can only return empty text or a made-up
 * phrase. No I/O, no state.
 */

/**
 * Root-mean-square level, on the full-scale range of -1 to 1, below which a 100 ms window counts as silence.
 * 0.001 is about -60 dBFS: a level only digital silence and the faintest dither stay under. Speech quieter
 * than that is not expected, and a chunk is judged by its loudest window, so a short quiet phrase inside a
 * long silent slab still passes.
 */
export const SILENCE_RMS_THRESHOLD = 0.001

/** Length of one analysis window, in seconds. */
const WINDOW_SECONDS = 0.1

/** RMS level of a PCM chunk; 0 for an empty one. */
export function chunkRms(samples: Float32Array): number {
  if (samples.length === 0) return 0
  let sumOfSquares = 0
  for (const sample of samples) sumOfSquares += sample * sample
  return Math.sqrt(sumOfSquares / samples.length)
}

/**
 * True when the chunk carries nothing to transcribe: every 100 ms window (a trailing partial window counts as
 * its own) is below the threshold. A non-finite sample never reads as silent. An empty chunk is silent.
 */
export function isSilentChunk(
  samples: Float32Array,
  threshold: number = SILENCE_RMS_THRESHOLD,
  sampleRate = 16_000
): boolean {
  const windowLength = Math.max(1, Math.round(sampleRate * WINDOW_SECONDS))
  for (let start = 0; start < samples.length; start += windowLength) {
    if (!(chunkRms(samples.subarray(start, start + windowLength)) < threshold)) return false
  }
  return true
}
