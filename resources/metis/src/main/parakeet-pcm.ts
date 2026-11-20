/**
 * Parakeet TDT 0.6B v3 (the bundled `sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8` pack) returns an empty
 * transcript when a short utterance is followed by about 400ms of trailing silence. The silence changes
 * the per-feature mel normalization of the speech that came before it, and the decoder emits no tokens.
 * NVIDIA records this as parakeet-tdt-0.6b-v3 decoding the same crop to text, and that crop plus a 400ms
 * zero tail to ''.
 *
 * Live turns are cut by the VAD only after ~0.6s of trailing quiet (shared/vad.ts ENDPOINT). Every
 * endpointed window therefore hits the failure, so a Parakeet session produces no lines and then looks
 * stalled. Sherpa replaces `featureDim` from the encoder metadata (128 for this pack), so the hardcoded
 * 80 in the recognizer config is not the cause. This trim keeps the speech and a 100ms decay, under the
 * 400ms failure.
 */

const FRAME = 160 // 10ms at 16 kHz
const QUIET_RMS = 0.006 // the VAD's exit threshold: quieter than this is the endpoint tail, not speech
const KEEP_TAIL_FRAMES = 10 // 100ms of decay, well under the 400ms empty-decode tail

/** Drops a long quiet tail. An all-quiet buffer is returned unchanged so genuine silence stays silence. */
export function trimParakeetEndpointTail(samples: Float32Array): Float32Array {
  const frames = Math.floor(samples.length / FRAME)
  if (frames === 0) return samples
  let lastLoud = -1
  for (let frame = frames - 1; frame >= 0; frame--) {
    let sum = 0
    const start = frame * FRAME
    for (let i = 0; i < FRAME; i++) {
      const sample = samples[start + i]
      sum += sample * sample
    }
    if (Math.sqrt(sum / FRAME) >= QUIET_RMS) {
      lastLoud = frame
      break
    }
  }
  if (lastLoud < 0) return samples
  const end = Math.min(samples.length, (lastLoud + 1 + KEEP_TAIL_FRAMES) * FRAME)
  if (end >= samples.length) return samples
  return samples.subarray(0, end)
}
