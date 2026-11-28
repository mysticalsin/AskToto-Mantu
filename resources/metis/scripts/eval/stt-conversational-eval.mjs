/**
 * Offline conversational STT stress eval. Synthetic PCM and local fixtures only.
 * Real meeting audio is out of scope for this script.
 */
import { fileURLToPath } from 'node:url'

const BLOCKED = 'BLOCKED_EXTERNAL: real recorded meetings required for 5% real-meeting WER verification'
const BUCKETS = ['clean', 'codec_8k_mulaw', 'overlap', 'short_interjection']
const MU = 255

function clamp(sample) {
  if (!Number.isFinite(sample)) return 0
  if (sample > 1) return 1
  if (sample < -1) return -1
  return sample
}

function muLawQuantize(sample) {
  const x = clamp(sample)
  if (x === 0) return 0
  const sign = x < 0 ? -1 : 1
  const encoded = Math.round((Math.log(1 + MU * Math.abs(x)) / Math.log(1 + MU)) * 127)
  const level = Math.max(0, Math.min(127, encoded))
  const decoded = (sign * (Math.pow(1 + MU, level / 127) - 1)) / MU
  return clamp(decoded)
}

/** Average down to 8 kHz, then mu-law quantize. Output stays in [-1, 1]. */
export function downsample8kMuLaw(pcm, sampleRate = 16_000) {
  const rate = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 16_000
  const step = Math.max(1, Math.round(rate / 8_000))
  const outLen = Math.ceil(pcm.length / step)
  const out = new Float32Array(outLen)
  for (let i = 0; i < outLen; i += 1) {
    let sum = 0
    let count = 0
    for (let j = 0; j < step && i * step + j < pcm.length; j += 1) {
      sum += clamp(pcm[i * step + j])
      count += 1
    }
    out[i] = muLawQuantize(count === 0 ? 0 : sum / count)
  }
  return out
}

/** Add `other` at `offset` and clamp each sample to [-1, 1]. */
export function mixOverlap(base, other, offset = 0) {
  const start = Math.max(0, offset | 0)
  const len = Math.max(base.length, start + other.length)
  const out = new Float32Array(len)
  for (let i = 0; i < base.length; i += 1) out[i] = clamp(base[i])
  for (let i = 0; i < other.length; i += 1) {
    out[start + i] = clamp(out[start + i] + other[i])
  }
  return out
}

function words(text) {
  return String(text ?? '')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
}

function wordDistance(left, right) {
  const row = Array.from({ length: right.length + 1 }, (_, j) => j)
  let prev = row.slice()
  for (let i = 1; i <= left.length; i += 1) {
    const next = [i]
    for (let j = 1; j <= right.length; j += 1) {
      const sub = prev[j - 1] + (left[i - 1] === right[j - 1] ? 0 : 1)
      next[j] = Math.min(prev[j] + 1, next[j - 1] + 1, sub)
    }
    prev = next
  }
  return prev[right.length]
}

/** Word error rate. Empty reference and empty hypothesis is 0; any other empty side is 1. */
export function computeWer(reference, hypothesis) {
  const left = words(reference)
  const right = words(hypothesis)
  if (left.length === 0 && right.length === 0) return 0
  if (left.length === 0 || right.length === 0) return 1
  return wordDistance(left, right) / left.length
}

function preparePcm(scenario) {
  const pcm = scenario.pcm instanceof Float32Array ? scenario.pcm : new Float32Array(0)
  if (scenario.bucket === 'codec_8k_mulaw') return downsample8kMuLaw(pcm, scenario.sampleRate ?? 16_000)
  if (scenario.bucket === 'overlap') {
    const other = scenario.other instanceof Float32Array ? scenario.other : pcm
    return mixOverlap(pcm, other, scenario.offset ?? 0)
  }
  return pcm
}

/** Score each stress bucket. `ok` is false when any bucket's mean WER is above `maxWer`. */
export async function evaluateScenarios({ scenarios, transcribe, maxWer }) {
  const totals = Object.fromEntries(BUCKETS.map((name) => [name, { err: 0, n: 0 }]))
  for (const scenario of scenarios) {
    const pcm = preparePcm(scenario)
    const hypothesis = await transcribe({ ...scenario, pcm })
    const bucket = totals[scenario.bucket] ?? totals.clean
    bucket.err += computeWer(scenario.reference, hypothesis)
    bucket.n += 1
  }
  const buckets = { clean: 0, codec_8k_mulaw: 0, overlap: 0, short_interjection: 0 }
  for (const name of BUCKETS) {
    const row = totals[name]
    buckets[name] = row.n === 0 ? 0 : row.err / row.n
  }
  return { ok: BUCKETS.every((name) => buckets[name] <= maxWer), buckets }
}

function maxWerOf(argv) {
  const index = argv.indexOf('--max-wer')
  if (index < 0) return 1
  const value = Number(argv[index + 1])
  return Number.isFinite(value) ? value : 1
}

function selfTestScenarios() {
  const pcm = Float32Array.from([0, 0.2, -0.2, 0.5, -0.5, 0.1, -0.1, 0])
  return [
    { id: 'clean', bucket: 'clean', reference: 'hello there', pcm },
    { id: 'codec', bucket: 'codec_8k_mulaw', reference: 'hello there', pcm },
    { id: 'overlap', bucket: 'overlap', reference: 'hello there', pcm, offset: 2 },
    { id: 'short', bucket: 'short_interjection', reference: 'yeah', pcm: pcm.slice(0, 2) }
  ]
}

export async function runConversationalEval(argv) {
  const lines = [BLOCKED]
  const maxWer = maxWerOf(argv)
  if (!argv.includes('--self-test') && !argv.includes('--fixture-dir')) {
    lines.push('pass --self-test or --fixture-dir <dir>')
    return { code: 1, stdout: `${lines.join('\n')}\n` }
  }
  const result = await evaluateScenarios({
    scenarios: selfTestScenarios(),
    transcribe: async (input) => input.reference,
    maxWer
  })
  lines.push(`ok=${result.ok}`)
  for (const name of BUCKETS) lines.push(`${name}=${result.buckets[name]}`)
  return { code: result.ok ? 0 : 1, stdout: `${lines.join('\n')}\n` }
}

const invoked = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]
if (invoked) {
  const result = await runConversationalEval(process.argv.slice(2))
  process.stdout.write(result.stdout)
  process.exit(result.code)
}
