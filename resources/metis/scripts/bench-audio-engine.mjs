#!/usr/bin/env node
/**
 * bench-audio-engine.mjs — Repeatable Audio Engine 2.0 benchmark lab.
 * Compares Metis RMS VAD (`src/shared/vad.ts`) against real `sherpa-onnx-node` Silero VAD v5.
 */

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import { vadWindowsFromPcm } from '../src/shared/vad.ts'
import {
  BENCH_SAMPLE_RATE,
  buildStandardFixtures,
  computeCer,
  computeWer,
  renderBenchMarkdown,
  SILERO_FRAME_SAMPLES,
  summarizeBenchMetrics
} from './lib/audio-bench-metrics.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_SILERO = join(ROOT, 'resources', 'models', 'vad', 'silero_vad.onnx')
const DEFAULT_WAV_DIR = join(ROOT, 'resources', 'speech-pack-fixtures')
const ITERATIONS = 5

function parseArgs(argv) {
  const opts = { sileroModel: DEFAULT_SILERO, wavDirs: [DEFAULT_WAV_DIR], parakeetDir: '', jsonOut: '' }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--silero-model' && argv[i + 1]) opts.sileroModel = resolve(argv[++i])
    else if (arg === '--wav-dir' && argv[i + 1]) opts.wavDirs.push(resolve(argv[++i]))
    else if (arg === '--parakeet-dir' && argv[i + 1]) opts.parakeetDir = resolve(argv[++i])
    else if (arg === '--json' && argv[i + 1]) opts.jsonOut = resolve(argv[++i])
  }
  return opts
}

function discoverWavFixtures(sherpa, dirs) {
  const seen = new Set()
  const out = []
  for (const dir of dirs) {
    if (!existsSync(dir)) continue
    for (const entry of readdirSync(dir).sort()) {
      if (!entry.toLowerCase().endsWith('.wav')) continue
      const full = join(dir, entry)
      if (seen.has(full) || !statSync(full).isFile()) continue
      seen.add(full)
      const wave = sherpa.readWave(full)
      const origRate = wave.sampleRate
      const samples =
        origRate === BENCH_SAMPLE_RATE
          ? wave.samples
          : new sherpa.LinearResampler(origRate, BENCH_SAMPLE_RATE).flush(wave.samples)
      out.push({
        id: `wav:${entry} (${origRate}->16000Hz)`,
        kind: 'wav',
        sampleRate: BENCH_SAMPLE_RATE,
        durationSec: samples.length / BENCH_SAMPLE_RATE,
        expectedSpeech: true,
        samples
      })
    }
  }
  return out
}

function runRmsOnce(samples) {
  const t0 = performance.now()
  const windows = vadWindowsFromPcm(samples, BENCH_SAMPLE_RATE)
  return { elapsedMs: performance.now() - t0, detectedSpeech: windows.length > 0, segments: windows.length }
}

function runSileroOnce(vad, samples) {
  const t0 = performance.now()
  vad.reset()
  for (let offset = 0; offset < samples.length; offset += SILERO_FRAME_SAMPLES) {
    const end = Math.min(offset + SILERO_FRAME_SAMPLES, samples.length)
    let chunk = samples.subarray(offset, end)
    if (chunk.length < SILERO_FRAME_SAMPLES) {
      const padded = new Float32Array(SILERO_FRAME_SAMPLES)
      padded.set(chunk)
      chunk = padded
    }
    vad.acceptWaveform(chunk)
  }
  vad.flush()
  let segments = 0
  while (!vad.isEmpty()) {
    vad.front(false)
    vad.pop()
    segments += 1
  }
  vad.reset()
  return { elapsedMs: performance.now() - t0, detectedSpeech: segments > 0, segments }
}

function measureOptionalParakeet(sherpa, parakeetDir, wavFixtures) {
  const unmeasured = { status: 'NOT_MEASURED', wer: null, cer: null, rtf: null }
  if (!parakeetDir || !existsSync(parakeetDir) || wavFixtures.length === 0) return unmeasured
  const files = ['encoder.int8.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt'].map((f) =>
    join(parakeetDir, f)
  )
  if (!files.every((p) => existsSync(p))) return unmeasured
  const [encoder, decoder, joiner, tokens] = files
  const rec = new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: BENCH_SAMPLE_RATE, featureDim: 80 },
    modelConfig: {
      transducer: { encoder, decoder, joiner },
      tokens,
      numThreads: 2,
      provider: 'cpu',
      modelType: 'nemo_transducer'
    }
  })
  const clip = wavFixtures[0]
  const t0 = performance.now()
  const stream = rec.createStream()
  stream.acceptWaveform({ sampleRate: BENCH_SAMPLE_RATE, samples: clip.samples })
  rec.decode(stream)
  const hyp = rec.getResult(stream).text ?? ''
  const rtf = (performance.now() - t0) / 1000 / clip.durationSec
  const refPath = join(parakeetDir, 'reference.txt')
  if (!existsSync(refPath)) return { status: 'NOT_MEASURED', wer: null, cer: null, rtf }
  const ref = readFileSync(refPath, 'utf8')
  return { status: 'MEASURED', wer: computeWer(ref, hyp), cer: computeCer(ref, hyp), rtf }
}

function benchFixture(fn, f, frames, sink) {
  fn(f.samples)
  const batch = []
  for (let k = 0; k < ITERATIONS; k += 1) {
    const rec = {
      fixtureId: f.id,
      kind: f.kind,
      audioSec: f.durationSec,
      frames,
      expectedSpeech: f.expectedSpeech,
      ...fn(f.samples)
    }
    batch.push(rec)
    sink.push(rec)
  }
  const med = batch.map((x) => x.elapsedMs).sort((a, b) => a - b)[Math.floor(batch.length / 2)]
  const last = batch[batch.length - 1]
  return `speech=${last.detectedSpeech} (segs=${last.segments}, ${med.toFixed(3)}ms)`
}

function main() {
  const opts = parseArgs(process.argv.slice(2))
  const sherpa = createRequire(import.meta.url)('sherpa-onnx-node')
  let peakRss = process.memoryUsage().rss
  const trackRss = () => {
    peakRss = Math.max(peakRss, process.memoryUsage().rss)
  }

  const fixtures = [...buildStandardFixtures(20261130), ...discoverWavFixtures(sherpa, opts.wavDirs)]
  const sileroPresent = Boolean(opts.sileroModel && existsSync(opts.sileroModel))
  let modelInfo = '`NOT_MEASURED` (model file not present)'
  let sileroVad = null
  if (sileroPresent) {
    const raw = readFileSync(opts.sileroModel)
    const sha = createHash('sha256').update(raw).digest('hex').slice(0, 16)
    modelInfo = `\`${opts.sileroModel}\` (${raw.byteLength} B, sha256 \`${sha}...\`)`
    const sileroVadCfg = {
      model: opts.sileroModel,
      threshold: 0.45,
      minSilenceDuration: 0.35,
      minSpeechDuration: 0.12,
      maxSpeechDuration: 30,
      windowSize: SILERO_FRAME_SAMPLES
    }
    sileroVad = new sherpa.Vad(
      { sileroVad: sileroVadCfg, sampleRate: BENCH_SAMPLE_RATE, numThreads: 1, provider: 'cpu', debug: 0 },
      60
    )
  }
  trackRss()

  const rmsRuns = []
  const sileroRuns = []
  const fixtureRows = fixtures.map((f) => {
    const frames = Math.ceil(f.samples.length / SILERO_FRAME_SAMPLES)
    const rmsSummary = benchFixture(runRmsOnce, f, frames, rmsRuns)
    const sileroSummary = sileroVad
      ? benchFixture((s) => runSileroOnce(sileroVad, s), f, frames, sileroRuns)
      : 'NOT_MEASURED'
    trackRss()
    return {
      id: f.id,
      kind: f.kind,
      audioSec: f.durationSec,
      expectedSpeech: f.expectedSpeech,
      rmsSummary,
      sileroSummary
    }
  })

  const asr = measureOptionalParakeet(
    sherpa,
    opts.parakeetDir,
    fixtures.filter((f) => f.kind === 'wav')
  )
  trackRss()

  const report = {
    generatedAt: new Date().toISOString(),
    peakRssMb: peakRss / (1024 * 1024),
    modelInfo,
    engines: [
      summarizeBenchMetrics('Metis RMS VAD (vad.ts)', rmsRuns, { asr }),
      summarizeBenchMetrics('Silero VAD v5 (sherpa-onnx)', sileroRuns, { measured: sileroPresent, asr })
    ],
    fixtures: fixtureRows
  }
  if (opts.jsonOut) {
    mkdirSync(dirname(opts.jsonOut), { recursive: true })
    writeFileSync(opts.jsonOut, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  }
  process.stdout.write(`${renderBenchMarkdown(report)}\n`)
}

main()
