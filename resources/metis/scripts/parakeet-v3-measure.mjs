/**
 * Local measurement for the shipped int8 Parakeet model.
 * Reads files that are already on disk. It does not fetch weights and does not log credentials.
 *
 * Run: node scripts/parakeet-v3-measure.mjs
 */
import { createRequire } from 'node:module'
import { existsSync, readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { cpus, totalmem } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { performance } from 'node:perf_hooks'

const require = createRequire(import.meta.url)
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const modelDir = join(root, 'resources', 'asr', 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8')
const files = {
  encoder: join(modelDir, 'encoder.int8.onnx'),
  decoder: join(modelDir, 'decoder.int8.onnx'),
  joiner: join(modelDir, 'joiner.int8.onnx'),
  tokens: join(modelDir, 'tokens.txt')
}
const wavs = ['en', 'fr', 'es', 'de'].map((lang) => ({
  lang,
  path: join(modelDir, 'test_wavs', `${lang}.wav`)
}))
const EN_REF = 'ask not what your country can do for you ask what you can do for your country'

function threadsForThisMachine() {
  const cores = cpus().length
  const byCpu = Math.min(4, Math.max(1, Math.floor(0.75 * cores)))
  const ramGB = Math.ceil(totalmem() / 1024 ** 3)
  return ramGB > 8 ? byCpu : Math.min(byCpu, 2)
}

function coremlTokenPresent() {
  const dylib = join(root, 'node_modules', 'sherpa-onnx-darwin-arm64', 'libsherpa-onnx-c-api.dylib')
  if (!existsSync(dylib)) return { present: false, reason: 'pinned macOS runtime library is not in this tree' }
  const bytes = readFileSync(dylib)
  return { present: bytes.includes(Buffer.from('coreml')), bytes: bytes.length }
}

function words(text) {
  return text.toLowerCase().match(/[a-z0-9']+/g) ?? []
}

function editDistance(left, right) {
  const row = new Array(right.length + 1)
  for (let j = 0; j <= right.length; j++) row[j] = j
  for (let i = 1; i <= left.length; i++) {
    let previous = row[0]
    row[0] = i
    for (let j = 1; j <= right.length; j++) {
      const next = left[i - 1] === right[j - 1] ? previous : Math.min(previous, row[j - 1], row[j]) + 1
      previous = row[j]
      row[j] = next
    }
  }
  return row[right.length]
}

function wer(reference, hypothesis) {
  const ref = words(reference)
  const hyp = words(hypothesis)
  if (ref.length === 0) return null
  return editDistance(ref, hyp) / ref.length
}

function withTail(wave, seconds) {
  if (seconds <= 0) return wave.samples
  const pad = Math.round(wave.sampleRate * seconds)
  const out = new Float32Array(wave.samples.length + pad)
  out.set(wave.samples)
  return out
}

function sliceSeconds(wave, seconds) {
  const count = Math.min(wave.samples.length, Math.round(wave.sampleRate * seconds))
  return wave.samples.subarray(0, count)
}

function loadRecognizer(sherpa, options) {
  const config = {
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      transducer: { encoder: files.encoder, decoder: files.decoder, joiner: files.joiner },
      tokens: files.tokens,
      numThreads: options.threads,
      provider: options.provider,
      modelType: 'nemo_transducer',
      debug: 0
    },
    decodingMethod: options.decodingMethod
  }
  if (options.maxActivePaths) config.maxActivePaths = options.maxActivePaths
  if (options.hotwordsFile) {
    config.hotwordsFile = options.hotwordsFile
    config.hotwordsScore = options.hotwordsScore
  }
  return new sherpa.OfflineRecognizer(config)
}

function decode(recognizer, samples, sampleRate) {
  const started = performance.now()
  const stream = recognizer.createStream()
  stream.acceptWaveform({ samples, sampleRate })
  recognizer.decode(stream)
  const text = String(recognizer.getResult(stream)?.text ?? '').trim()
  return { text, ms: performance.now() - started }
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid]
}

function timeDecode(recognizer, samples, sampleRate, runs) {
  const times = []
  let text = ''
  for (let i = 0; i < runs; i++) {
    const result = decode(recognizer, samples, sampleRate)
    text = result.text
    times.push(result.ms)
  }
  return { text, ms: median(times), runs }
}

function chunked(recognizer, wave, windowSec, overlapSec) {
  const window = Math.round(wave.sampleRate * windowSec)
  const hop = Math.max(1, window - Math.round(wave.sampleRate * overlapSec))
  const parts = []
  const started = performance.now()
  for (let at = 0; at < wave.samples.length; at += hop) {
    const piece = wave.samples.subarray(at, Math.min(wave.samples.length, at + window))
    const result = decode(recognizer, piece, wave.sampleRate)
    if (result.text) parts.push(result.text)
    if (at + window >= wave.samples.length) break
  }
  return { text: parts.join(' '), ms: performance.now() - started }
}

function main() {
  const missing = Object.entries(files).filter(([, path]) => !existsSync(path)).map(([name]) => name)
  const probe = coremlTokenPresent()
  const machineThreads = threadsForThisMachine()
  const receipt = {
    at: new Date().toISOString(),
    machineThreads,
    cores: cpus().length,
    ramGB: Math.ceil(totalmem() / 1024 ** 3),
    coremlProviderToken: probe.present,
    modelPresent: missing.length === 0,
    missing,
    fixtures: {},
    candidates: []
  }
  if (missing.length > 0) {
    process.stdout.write(`${JSON.stringify(receipt, null, 2)}\n`)
    return
  }
  const sherpa = require('sherpa-onnx-node')
  const waves = new Map(
    wavs.filter((item) => existsSync(item.path)).map((item) => [item.lang, sherpa.readWave(item.path)])
  )
  const baseline = loadRecognizer(sherpa, {
    threads: machineThreads,
    provider: 'cpu',
    decodingMethod: 'greedy_search'
  })
  receipt.rssBytesAfterBaselineLoad = process.memoryUsage().rss
  for (const [lang, wave] of waves) {
    const full = timeDecode(baseline, withTail(wave, 0.5), wave.sampleRate, 3)
    const bare = timeDecode(baseline, wave.samples, wave.sampleRate, 1)
    const head = { samples: sliceSeconds(wave, 0.64), sampleRate: wave.sampleRate }
    const partial = timeDecode(baseline, withTail(head, 0.5), wave.sampleRate, 2)
    const row = {
      baselineText: full.text,
      baselineMs: Math.round(full.ms),
      noTailText: bare.text,
      noTailMs: Math.round(bare.ms),
      noTailIdentical: bare.text === full.text,
      firstPartialMs: Math.round(partial.ms),
      audioSec: Number((wave.samples.length / wave.sampleRate).toFixed(2))
    }
    if (lang === 'en') row.wer = Number(wer(EN_REF, full.text).toFixed(4))
    receipt.fixtures[lang] = row
  }
  const en = waves.get('en')
  if (en) {
    const chunk = chunked(baseline, en, 3, 0.5)
    receipt.candidates.push({
      id: 'chunk',
      textIdentical: chunk.text === receipt.fixtures.en.baselineText,
      ms: Math.round(chunk.ms),
      baselineMs: receipt.fixtures.en.baselineMs
    })
  }

  function compare(id, options) {
    let recognizer
    try {
      recognizer = loadRecognizer(sherpa, options)
    } catch (error) {
      receipt.candidates.push({ id, error: error instanceof Error ? error.message : String(error) })
      return
    }
    const rows = {}
    for (const [lang, wave] of waves) {
      const result = timeDecode(recognizer, withTail(wave, 0.5), wave.sampleRate, 2)
      rows[lang] = {
        identical: result.text === receipt.fixtures[lang].baselineText,
        ms: Math.round(result.ms),
        baselineMs: receipt.fixtures[lang].baselineMs
      }
    }
    receipt.candidates.push({ id, rows })
    recognizer = null
  }

  for (const count of [1, 2, 4]) {
    if (count === machineThreads) continue
    compare(`threads-${count}`, { threads: count, provider: 'cpu', decodingMethod: 'greedy_search' })
  }
  compare('beam-4', {
    threads: machineThreads,
    provider: 'cpu',
    decodingMethod: 'modified_beam_search',
    maxActivePaths: 4
  })
  const hotDir = mkdtempSync(join(tmpdir(), 'parakeet-hot-'))
  const hotFile = join(hotDir, 'hot.txt')
  writeFileSync(hotFile, 'Marie Dupont\n', 'utf8')
  compare('hotwords-beam', {
    threads: machineThreads,
    provider: 'cpu',
    decodingMethod: 'modified_beam_search',
    maxActivePaths: 4,
    hotwordsFile: hotFile,
    hotwordsScore: 1.5
  })
  if (probe.present) {
    compare('coreml', { threads: machineThreads, provider: 'coreml', decodingMethod: 'greedy_search' })
  } else {
    receipt.candidates.push({ id: 'coreml', skipped: 'provider token absent; a request would fall back to cpu' })
  }
  receipt.candidates.push({
    id: 'fp16',
    skipped: 'no fp16 file in the verified manifest; a second encoder would exceed the 900 MB RAM cap'
  })
  process.stdout.write(`${JSON.stringify(receipt, null, 2)}\n`)
}

main()
