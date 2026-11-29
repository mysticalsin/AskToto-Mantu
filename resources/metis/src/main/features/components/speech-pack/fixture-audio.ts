/**
 * The pinned Parakeet fixture, without the Electron host. The self-test and the on-device
 * fit probe both resample and score this file through here.
 */
const HOST_SAMPLE_RATE = 16_000

/** Published output for the exact sherpa-onnx Parakeet v3 test_wavs/en.wav fixture. */
export const FIXTURE_TRANSCRIPT = 'ask not what your country can do for you ask what you can do for your country'

export function recognitionMatchesFixture(value: string): boolean {
  if (value.length > 1024) return false
  const expected = FIXTURE_TRANSCRIPT.split(' ')
  const actual = value.toLowerCase().match(/[a-z0-9]+/g) ?? []
  if (actual.length > 128) return false
  let previous = new Uint8Array(expected.length + 1)
  for (const actualWord of actual) {
    const current = new Uint8Array(expected.length + 1)
    for (let index = 1; index <= expected.length; index++) {
      current[index] =
        actualWord === expected[index - 1] ? previous[index - 1] + 1 : Math.max(previous[index], current[index - 1])
    }
    previous = current
  }
  return previous[expected.length] === expected.length
}

/**
 * The recognizer host takes 16 kHz mono. A triangular window as wide as the rate ratio low-passes while it interpolates,
 * so a higher-rate fixture (the shipped en.wav is 24 kHz) reaches the host at 16 kHz without aliasing it.
 */
export function resampleToHostRate(samples: Float32Array, sourceRate: number): Float32Array {
  if (sourceRate === HOST_SAMPLE_RATE) return samples
  const ratio = sourceRate / HOST_SAMPLE_RATE
  const half = Math.max(1, ratio)
  const out = new Float32Array(Math.floor(samples.length / ratio))
  for (let index = 0; index < out.length; index++) {
    const centre = index * ratio
    const from = Math.max(0, Math.ceil(centre - half))
    const to = Math.min(samples.length - 1, Math.floor(centre + half))
    let sum = 0
    let weight = 0
    for (let at = from; at <= to; at++) {
      const w = 1 - Math.abs(at - centre) / half
      sum += samples[at] * w
      weight += w
    }
    out[index] = weight > 0 ? sum / weight : 0
  }
  return out
}
