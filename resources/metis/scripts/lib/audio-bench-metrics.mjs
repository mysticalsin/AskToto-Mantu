/**
 * Pure metrics, deterministic 16 kHz synthetic audio fixtures, and Markdown/JSON reporting
 * for the Métis Audio Engine 2.0 benchmark lab. Unmeasured paths stay `NOT_MEASURED`.
 */

export const BENCH_SAMPLE_RATE = 16_000
export const SILERO_FRAME_SAMPLES = 512

/** @param {string} text @returns {string} */
export function normalizeEvalText(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function levenshtein(left, right) {
  const m = left.length
  const n = right.length
  if (m === 0) return n
  if (n === 0) return m
  let prev = Array.from({ length: n + 1 }, (_, j) => j)
  let curr = new Array(n + 1).fill(0)
  for (let i = 1; i <= m; i += 1) {
    curr[0] = i
    for (let j = 1; j <= n; j += 1) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost)
    }
    const swap = prev
    prev = curr
    curr = swap
  }
  return prev[n]
}

/** @param {string} reference @param {string} hypothesis @returns {number} */
export function computeWer(reference, hypothesis) {
  const ref = normalizeEvalText(reference).split(/\s+/).filter(Boolean)
  const hyp = normalizeEvalText(hypothesis).split(/\s+/).filter(Boolean)
  if (ref.length === 0) return hyp.length === 0 ? 0 : 1
  return levenshtein(ref, hyp) / ref.length
}

/** @param {string} reference @param {string} hypothesis @returns {number} */
export function computeCer(reference, hypothesis) {
  const ref = Array.from(normalizeEvalText(reference))
  const hyp = Array.from(normalizeEvalText(hypothesis))
  if (ref.length === 0) return hyp.length === 0 ? 0 : 1
  return levenshtein(ref, hyp) / ref.length
}

function mulberry32(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let z = Math.imul(state ^ (state >>> 15), 1 | state)
    z = (z + Math.imul(z ^ (z >>> 7), 61 | z)) ^ z
    return ((z ^ (z >>> 14)) >>> 0) / 4294967296
  }
}

function addVoicedSpan(out, startSec, endSec, f0Hz, rng) {
  const start = Math.max(0, Math.round(startSec * BENCH_SAMPLE_RATE))
  const end = Math.min(out.length, Math.round(endSec * BENCH_SAMPLE_RATE))
  for (let i = start; i < end; i += 1) {
    const t = (i - start) / BENCH_SAMPLE_RATE
    const syllable = Math.max(0.04, Math.sin(Math.PI * 4.5 * t) ** 2)
    let voice = 0
    for (let h = 1; h <= 8; h += 1) {
      const weight = h === 4 || h === 5 ? 0.9 : 1 / h
      voice += weight * Math.sin(2 * Math.PI * f0Hz * h * t + h * 0.3)
    }
    const consonant = t < 0.05 ? (rng() * 2 - 1) * 0.15 : 0
    out[i] = Math.max(-0.95, Math.min(0.95, out[i] + syllable * (voice * 0.09 + consonant)))
  }
}

const makeFixture = (id, kind, durationSec, expectedSpeech, samples, speakerIntervals) => ({
  id,
  kind,
  sampleRate: BENCH_SAMPLE_RATE,
  durationSec,
  expectedSpeech,
  samples,
  ...(speakerIntervals ? { speakerIntervals } : {})
})

/**
 * @typedef {{speaker: string, startSec: number, endSec: number}} SpeakerInterval
 * @typedef {{id: string, kind: string, sampleRate: number, durationSec: number,
 *   expectedSpeech: boolean, samples: Float32Array, speakerIntervals?: SpeakerInterval[]}} BenchFixture
 * @param {number} [seed]
 * @returns {BenchFixture[]}
 */
export function buildStandardFixtures(seed = 20261130) {
  const rng = mulberry32(seed)
  const silence = new Float32Array(3 * BENCH_SAMPLE_RATE)
  const noise = new Float32Array(3 * BENCH_SAMPLE_RATE)
  let pink = 0
  for (let i = 0; i < noise.length; i += 1) {
    pink = 0.82 * pink + 0.18 * (rng() * 2 - 1)
    noise[i] = pink * 0.035
  }

  const hum = new Float32Array(6 * BENCH_SAMPLE_RATE)
  for (let i = 0; i < hum.length; i += 1) {
    const t = i / BENCH_SAMPLE_RATE
    const chord =
      0.55 * Math.sin(2 * Math.PI * 120 * t) +
      0.3 * Math.sin(2 * Math.PI * 240 * t) +
      0.15 * Math.sin(2 * Math.PI * 360 * t)
    hum[i] = 3.0 * 0.024 * chord + (rng() * 2 - 1) * 0.002
  }

  const shortBurst = new Float32Array(Math.round(0.6 * BENCH_SAMPLE_RATE))
  for (let i = 0; i < shortBurst.length; i += 1) shortBurst[i] = (rng() * 2 - 1) * 0.0004
  addVoicedSpan(shortBurst, 0.08, 0.5, 138, rng)

  const twoSpeaker = new Float32Array(4 * BENCH_SAMPLE_RATE)
  const intervals = [
    { speaker: 'speaker-a', startSec: 0.2, endSec: 1.6 },
    { speaker: 'speaker-b', startSec: 1.2, endSec: 2.8 },
    { speaker: 'speaker-a', startSec: 2.4, endSec: 3.6 }
  ]
  addVoicedSpan(twoSpeaker, 0.2, 1.6, 125, rng)
  addVoicedSpan(twoSpeaker, 1.2, 2.8, 212, rng)
  addVoicedSpan(twoSpeaker, 2.4, 3.6, 132, rng)

  return [
    makeFixture('pure-silence-3s', 'noise', 3, false, silence),
    makeFixture('steady-noise-bed-3s', 'noise', 3, false, noise),
    makeFixture('boosted-hum-bed-6s', 'noise', 6, false, hum),
    makeFixture('short-utterance-0.6s', 'speech', 0.6, true, shortBurst),
    makeFixture('two-speaker-overlap-4s', 'two-speaker', 4, true, twoSpeaker, intervals)
  ]
}

const rateOf = (list, pred) => (list.length > 0 ? list.filter(pred).length / list.length : null)

export function summarizeBenchMetrics(engine, samples, opts = {}) {
  const asr = opts.asr ?? { status: 'NOT_MEASURED', wer: null, cer: null, rtf: null }
  if (opts.measured === false || samples.length === 0) {
    const nulls = { meanMs: null, p50Ms: null, p95Ms: null, msPerFrame: null, rtf: null }
    const rates = { noiseRejectionRate: null, shortSpeechRecall: null, speechRecall: null }
    return { engine, status: 'NOT_MEASURED', runs: 0, ...nulls, ...rates, asr }
  }
  const sorted = samples.map((s) => s.elapsedMs).sort((a, b) => a - b)
  const n = sorted.length
  const totalMs = sorted.reduce((acc, v) => acc + v, 0)
  const totalFrames = samples.reduce((acc, s) => acc + s.frames, 0)
  const totalAudioSec = samples.reduce((acc, s) => acc + s.audioSec, 0)
  const p50Ms = n % 2 === 1 ? sorted[Math.floor(n / 2)] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2
  const p95Ms = sorted[Math.min(n - 1, Math.max(0, Math.ceil(0.95 * n) - 1))]
  const noiseRuns = samples.filter((s) => s.expectedSpeech === false)
  const shortRuns = samples.filter((s) => s.expectedSpeech === true && s.audioSec <= 1.0)
  const speechRuns = samples.filter((s) => s.expectedSpeech === true)
  return {
    engine,
    status: 'MEASURED',
    runs: n,
    meanMs: totalMs / n,
    p50Ms,
    p95Ms,
    msPerFrame: totalFrames > 0 ? totalMs / totalFrames : null,
    rtf: totalAudioSec > 0 ? totalMs / 1000 / totalAudioSec : null,
    noiseRejectionRate: rateOf(noiseRuns, (s) => !s.detectedSpeech),
    shortSpeechRecall: rateOf(shortRuns, (s) => s.detectedSpeech),
    speechRecall: rateOf(speechRuns, (s) => s.detectedSpeech),
    asr
  }
}

const fmt = (value, digits = 3) =>
  typeof value === 'number' && Number.isFinite(value) ? value.toFixed(digits) : 'NOT_MEASURED'
const pct = (value) =>
  typeof value === 'number' && Number.isFinite(value) ? `${(value * 100).toFixed(1)}%` : 'NOT_MEASURED'
const mdRow = (cells) => `| ${cells.join(' | ')} |`
const ENGINE_COLS = [
  'Engine|Status|Mean (ms)|p50 (ms)|p95 (ms)|ms / 32ms frame',
  'RTF|Noise Rejection|Short-Speech Recall|Speech Recall|ASR WER / CER'
]
  .join('|')
  .split('|')

export function renderBenchMarkdown(report) {
  const lines = [
    '# Métis Audio Engine 2.0 Benchmark Report',
    '',
    `- Generated: \`${report.generatedAt}\``,
    `- Peak RSS: \`${fmt(report.peakRssMb, 1)} MB\``,
    ...(report.modelInfo ? [`- Silero VAD Model: ${report.modelInfo}`] : []),
    '',
    '## Engine Comparison',
    '',
    mdRow(ENGINE_COLS),
    mdRow(ENGINE_COLS.map(() => '---'))
  ]
  for (const e of report.engines) {
    const asrCell = e.asr.status === 'MEASURED' ? `${pct(e.asr.wer)} / ${pct(e.asr.cer)}` : 'NOT_MEASURED'
    const timings = [fmt(e.meanMs, 3), fmt(e.p50Ms, 3), fmt(e.p95Ms, 3), fmt(e.msPerFrame, 4), fmt(e.rtf, 5)]
    const rates = [pct(e.noiseRejectionRate), pct(e.shortSpeechRecall), pct(e.speechRecall), asrCell]
    lines.push(mdRow([e.engine, e.status, ...timings, ...rates]))
  }
  if (report.fixtures.length > 0) {
    const fCols = ['Fixture', 'Kind', 'Audio (s)', 'Expected Speech', 'Metis RMS VAD', 'Silero VAD v5']
    lines.push('', '## Per-Fixture Breakdown (Median of Timed Runs)', '', mdRow(fCols), mdRow(fCols.map(() => '---')))
    for (const f of report.fixtures) {
      lines.push(mdRow([f.id, f.kind, fmt(f.audioSec, 2), String(f.expectedSpeech), f.rmsSummary, f.sileroSummary]))
    }
  }
  return lines.join('\n')
}
