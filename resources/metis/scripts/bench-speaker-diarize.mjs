#!/usr/bin/env node
// Times speaker embedding ('embed') and window analysis ('diarize') on 6 s windows of the QA fixture and prints
// p50 and p95 for each. Needs the models and the fixture:
//   node scripts/fetch-speaker-model.mjs
//   node scripts/qa/make-speaker-fixture.mjs --out "$TMPDIR/spk-fixture"
//   node scripts/bench-speaker-diarize.mjs [--fixture "$TMPDIR/spk-fixture"] [--windows 20]
// It loads the same native addon in this process, like the helper does, with one thread per model.
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { performance } from 'node:perf_hooks'

const SR = 16_000
const WINDOW = 6 * SR
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const embeddingModel = join(repoRoot, 'resources', 'models', 'speaker', 'embedding.onnx')
const segmentationModel = join(repoRoot, 'resources', 'models', 'speaker', 'segmentation.onnx')

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : fallback
}

const fixture = resolve(arg('fixture', join(process.env.TMPDIR ?? tmpdir(), 'spk-fixture')))
const count = Number(arg('windows', '20'))
const wavFile = join(fixture, 'them-two-voices.wav')
for (const file of [embeddingModel, segmentationModel, wavFile]) {
  if (!existsSync(file)) {
    console.error(`[bench-speaker-diarize] missing ${file}`)
    process.exit(1)
  }
}

function readWav(path) {
  const buf = readFileSync(path)
  let offset = 12
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4)
    const size = buf.readUInt32LE(offset + 4)
    if (id === 'data') {
      const n = Math.min(size, buf.length - offset - 8) >> 1
      return Float32Array.from({ length: n }, (_, i) => buf.readInt16LE(offset + 8 + i * 2) / 32768)
    }
    offset += 8 + size + (size % 2)
  }
  throw new Error(`No data chunk in ${path}`)
}

function percentile(sorted, p) {
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]
}

function report(label, times) {
  const sorted = [...times].sort((a, b) => a - b)
  console.log(
    `${label}: n=${sorted.length} p50=${percentile(sorted, 0.5).toFixed(0)} ms p95=${percentile(sorted, 0.95).toFixed(0)} ms`
  )
}

const sherpa = createRequire(import.meta.url)('sherpa-onnx-node')
const audio = readWav(wavFile)
const step = Math.max(1, Math.floor((audio.length - WINDOW) / Math.max(1, count - 1)))
const windows = Array.from({ length: count }, (_, i) => audio.subarray(i * step, i * step + WINDOW)).filter(
  (w) => w.length === WINDOW
)

const extractor = new sherpa.SpeakerEmbeddingExtractor({ model: embeddingModel, numThreads: 1, provider: 'cpu' })
const diarizer = new sherpa.OfflineSpeakerDiarization({
  segmentation: { pyannote: { model: segmentationModel }, numThreads: 1 },
  embedding: { model: embeddingModel, numThreads: 1 },
  clustering: { numClusters: -1, threshold: 0.5 },
  minDurationOn: 0.3,
  minDurationOff: 0.5
})

async function embed(samples) {
  const stream = extractor.createStream()
  stream.acceptWaveform({ samples, sampleRate: SR })
  await extractor.compute(stream, false)
}

async function analyse(samples) {
  const segments = diarizer.process(samples)
  const bySpeaker = new Map()
  for (const s of segments) {
    const parts = bySpeaker.get(s.speaker) ?? []
    parts.push(samples.subarray(Math.round(s.start * SR), Math.round(s.end * SR)))
    bySpeaker.set(s.speaker, parts)
  }
  for (const parts of bySpeaker.values()) {
    const joined = new Float32Array(parts.reduce((n, p) => n + p.length, 0))
    let at = 0
    for (const p of parts) {
      joined.set(p, at)
      at += p.length
    }
    if (joined.length >= 12_800) await embed(joined)
  }
}

async function time(run) {
  const times = []
  await run(windows[0]) // warm up: first call builds sessions
  for (const w of windows) {
    const t0 = performance.now()
    await run(w)
    times.push(performance.now() - t0)
  }
  return times
}

report('embed   (6 s window)', await time(embed))
report('diarize (6 s window, segmentation + one embedding per voice)', await time(analyse))
