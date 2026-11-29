#!/usr/bin/env node
/**
 * Score the corpus on the product Parakeet path.
 * Writes asr-bench-report.json and asr-bench-report.md.
 * An A/A pass prints the spread a later change must beat.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { performance } from 'node:perf_hooks'
import { dirname, join } from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { SAMPLE_RATE, pcmFromBuffer } from './audio.mjs'
import { createEngine } from './engine.mjs'
import { modelLabel, resolveModelDir } from './model-dir.mjs'
import { characterErrorRate } from './normalize.mjs'
import { fixtureDiarization } from './diarize.mjs'
import { aaSpread, assertReportHasNoHome, buildReport, renderMarkdown, scoreClip } from './report.mjs'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../..')
const DEFAULT_TIMEOUT_MS = 120_000

function pcmEmbedding(value) {
  return value instanceof Float32Array && value.length > 0 ? value : null
}

/**
 * One embedding of this clip's PCM. This bench does not spawn the embedding host, so with no
 * `embed` function the model is not loaded and the separated error stays empty.
 */
async function embedClip(pcm, embed) {
  if (typeof embed !== 'function') return null
  try {
    return pcmEmbedding(await embed(pcm))
  } catch {
    return null
  }
}

export function loadManifest(dir) {
  let manifest
  try {
    manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))
  } catch {
    throw new Error('The corpus manifest is missing or is not JSON.')
  }
  if (!manifest || !Array.isArray(manifest.clips) || manifest.clips.length === 0) {
    throw new Error('The corpus manifest has no clips.')
  }
  for (const clip of manifest.clips) {
    if (!clip || typeof clip.id !== 'string' || typeof clip.file !== 'string') {
      throw new Error('A corpus clip is missing an id or a file.')
    }
    if (typeof clip.reference !== 'string' || typeof clip.category !== 'string') {
      throw new Error(`Clip ${clip.id} is missing a reference or a category.`)
    }
  }
  return manifest
}

/**
 * Keep every clip, or only those whose category or id prefix is requested.
 * @param {Array<{ id?: string, category?: string, smoke?: boolean }>} clips
 * @param {{ smokeOnly?: boolean, matches?: string[] }} [options]
 */
export function selectClips(clips, options = {}) {
  const smokeOnly = options.smokeOnly === true
  const rawMatches = Array.isArray(options.matches) ? options.matches : []
  const wanted = rawMatches.filter((item) => typeof item === 'string' && item.length > 0 && item.length <= 64)
  return clips.filter((clip) => {
    if (smokeOnly && clip.smoke !== true) return false
    if (wanted.length === 0) return true
    return wanted.some((item) => clip.category === item || String(clip.id).startsWith(item))
  })
}

export function decodeOpus(file) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        file,
        '-ac',
        '1',
        '-ar',
        String(SAMPLE_RATE),
        '-f',
        'f32le',
        'pipe:1'
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    )
    const out = []
    child.stdout.on('data', (chunk) => out.push(chunk))
    child.on('error', () => reject(new Error('ffmpeg is not available, so the clip could not be decoded.')))
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`Could not decode ${file.split(/[/\\]/).pop() || 'clip'}.`))
        return
      }
      const pcm = pcmFromBuffer(Buffer.concat(out))
      if (pcm.length === 0) reject(new Error(`Decoded audio is empty for ${file.split(/[/\\]/).pop() || 'clip'}.`))
      else resolve(pcm)
    })
  })
}

export async function withTimeout(work, ms, label) {
  let timer
  try {
    return await Promise.race([
      work,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Timed out after ${ms} ms on ${label}.`)), ms)
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}

function rowFrom(clip, text, latencyMs, pcm) {
  const scored = scoreClip(clip.reference, text)
  const audioSec = pcm.length / SAMPLE_RATE
  return {
    id: clip.id,
    category: clip.category,
    reference: clip.reference,
    ...scored,
    cer: characterErrorRate(clip.reference, text),
    latencyMs,
    audioSec,
    rtf: audioSec === 0 ? null : latencyMs / 1000 / audioSec
  }
}

function speakerSample(clips) {
  const voices = []
  const seen = new Set()
  for (const clip of clips) {
    if (typeof clip.voice !== 'string' || clip.voice.trim() === '' || seen.has(clip.voice)) continue
    seen.add(clip.voice)
    voices.push({ id: clip.id, voice: clip.voice })
    if (voices.length === 3) break
  }
  return voices.length >= 2 ? voices : undefined
}

/** Score clips. `transcribe` returns `{ text }` or a string. `aa` runs the same engine a second time. */
export async function runBench({
  clips,
  transcribe,
  aa = false,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  model = 'parakeet',
  home = undefined,
  embed = /** @type {((pcm: Float32Array) => Promise<Float32Array | null>) | undefined} */ (undefined)
}) {
  if (!Array.isArray(clips) || clips.length === 0) throw new Error('The bench has no clips.')
  const rows = []
  const second = []
  const embedded = new Map()
  let embedFailed = false
  for (const clip of clips) {
    if (!(clip.pcm instanceof Float32Array) || clip.pcm.length === 0) {
      throw new Error(`Clip ${clip.id || '(missing id)'} has no PCM.`)
    }
    if (typeof clip.voice === 'string' && clip.voice.trim() !== '') {
      const vector = await embedClip(clip.pcm, embed)
      if (!vector) embedFailed = true
      embedded.set(clip.id, vector)
    }
    const started = performance.now()
    const first = await withTimeout(Promise.resolve(transcribe(clip.pcm, clip)), timeoutMs, clip.id)
    const text = typeof first === 'string' ? first : String(first?.text ?? '')
    rows.push(rowFrom(clip, text, performance.now() - started, clip.pcm))
    if (aa) {
      const again = await withTimeout(Promise.resolve(transcribe(clip.pcm, clip)), timeoutMs, `${clip.id} repeat`)
      const againText = typeof again === 'string' ? again : String(again?.text ?? '')
      second.push(rowFrom(clip, againText, 0, clip.pcm))
    }
  }
  const spread = aa ? aaSpread(rows, second) : null
  const speakers = speakerSample(clips)
  const embeddings = speakers
    ? speakers.map((speaker) => (embedFailed ? null : embedded.get(speaker.id) ?? null))
    : undefined
  const diarization = speakers ? fixtureDiarization(speakers, embeddings) : null
  const report = buildReport({ rows, model, aa: spread, diarization })
  assertReportHasNoHome(report, home)
  return { report, spread }
}

export function formatSpread(spread) {
  if (!spread) return 'A/A was not run.'
  const pct = (value) => `${(value * 100).toFixed(2)}%`
  const band =
    `A/A spread ${pct(spread.spread)} ` + `(overall ${pct(spread.overall)}, max category ${pct(spread.maxCategory)}).`
  return `${band} A later change counts as better only when its WER delta exceeds this spread.`
}

function argValue(flag) {
  const index = process.argv.indexOf(flag)
  return index >= 0 ? process.argv[index + 1] : undefined
}

async function main() {
  const corpus = argValue('--corpus') || join(repoRoot, 'test-fixtures/asr-bench')
  const outDir = argValue('--out') || process.cwd()
  const smokeOnly = process.argv.includes('--smoke')
  const aa = !process.argv.includes('--no-aa')
  const matches = []
  for (let i = 0; i < process.argv.length; i += 1) {
    if (process.argv[i] === '--match' && typeof process.argv[i + 1] === 'string') matches.push(process.argv[i + 1])
  }
  const manifest = loadManifest(corpus)
  const selected = selectClips(manifest.clips, { smokeOnly, matches })
  if (selected.length === 0) throw new Error('No clips matched this run.')
  const clips = []
  for (const clip of selected) {
    const pcm = await decodeOpus(join(corpus, clip.file))
    clips.push({ ...clip, pcm })
  }
  const modelDir = resolveModelDir(repoRoot)
  const engine = await createEngine(modelDir)
  const { report, spread } = await runBench({
    clips,
    transcribe: (pcm, clip) => engine.transcribe(pcm, clip),
    aa,
    model: modelLabel(modelDir),
    home: homedir()
  })
  mkdirSync(outDir, { recursive: true })
  writeFileSync(join(outDir, 'asr-bench-report.json'), `${JSON.stringify(report, null, 2)}\n`)
  writeFileSync(join(outDir, 'asr-bench-report.md'), renderMarkdown(report))
  console.log(formatSpread(spread))
  console.log(`overall WER ${(report.overall.wer * 100).toFixed(2)}% on ${report.clips.length} clips`)
  console.log(`latency p50 ${report.latencyMs.p50} ms, p95 ${report.latencyMs.p95} ms`)
}

const invokedDirectly = process.argv[1] ? import.meta.url === pathToFileURL(process.argv[1]).href : false
if (invokedDirectly) {
  main().catch((error) => {
    const raw = error instanceof Error ? error.message : String(error)
    const safe = raw.replace(/\/Users\/[^/\s]+/g, '~').replace(/[A-Za-z]:\\Users\\[^\\\s]+/g, '~')
    console.error(safe)
    process.exitCode = 1
  })
}
