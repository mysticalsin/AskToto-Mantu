#!/usr/bin/env node
/**
 * Build the synthetic ASR corpus with macOS say and ffmpeg.
 * The same inputs write the same opus bytes. Noise is synthesized, never recorded.
 */
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawn } from 'node:child_process'
import {
  SAMPLE_RATE,
  assertDuration,
  bufferFromPcm,
  cafeBed,
  concatPcm,
  mixAtSnr,
  pcmFromBuffer,
  pinkNoise,
  silence,
  withEndPadding
} from './audio.mjs'
import { BASE_CLIPS, NOISE_SOURCES, NOISE_VARIANTS } from './clips.mjs'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../..')

export function generationBlock(platform, ffmpegOk) {
  if (platform !== 'darwin') {
    return 'macOS say is required to regenerate this corpus. Other platforms keep the committed clips.'
  }
  if (!ffmpegOk) return 'ffmpeg is not on PATH, so opus encoding and noise mixes were skipped.'
  return null
}

function run(cmd, args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] })
    const out = []
    const err = []
    child.stdout.on('data', (chunk) => out.push(chunk))
    child.stderr.on('data', (chunk) => err.push(chunk))
    child.on('error', (error) => reject(error))
    child.on('close', (code) => {
      const stderr = Buffer.concat(err).toString('utf8').trim()
      if (code !== 0) {
        reject(new Error(`${cmd} exited ${code}${stderr ? `: ${stderr.slice(0, 300)}` : ''}`))
        return
      }
      resolve(Buffer.concat(out))
    })
    if (input) child.stdin.end(input)
    else child.stdin.end()
  })
}

async function commandOk(cmd, args) {
  try {
    await run(cmd, args)
    return true
  } catch {
    return false
  }
}

function partsOf(clip) {
  if (Array.isArray(clip.parts) && clip.parts.length > 0) return clip.parts
  return [{ voice: clip.voice, rate: clip.rate, spoken: clip.spoken }]
}

async function speak(parts, work) {
  const pieces = []
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index]
    const aiff = join(work, `part-${index}.aiff`)
    await run('say', ['-v', part.voice, '-r', String(part.rate), '-o', aiff, part.spoken])
    const raw = await run('ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      aiff,
      '-ac',
      '1',
      '-ar',
      String(SAMPLE_RATE),
      '-f',
      'f32le',
      'pipe:1'
    ])
    pieces.push(pcmFromBuffer(raw))
    if (index < parts.length - 1) pieces.push(silence(0.35))
  }
  return withEndPadding(concatPcm(pieces))
}

export async function encodeOpus(samples, dest) {
  await run(
    'ffmpeg',
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-fflags',
      '+bitexact',
      '-f',
      'f32le',
      '-ar',
      String(SAMPLE_RATE),
      '-ac',
      '1',
      '-i',
      'pipe:0',
      '-map_metadata',
      '-1',
      '-c:a',
      'libopus',
      '-b:a',
      '24k',
      '-vbr',
      'off',
      '-compression_level',
      '10',
      '-application',
      'voip',
      '-frame_duration',
      '20',
      '-ac',
      '1',
      '-ar',
      String(SAMPLE_RATE),
      '-flags',
      '+bitexact',
      '-fflags',
      '+bitexact',
      dest
    ],
    bufferFromPcm(samples)
  )
}

function clipRecord(clip, samples, file, bytes, sha256) {
  return {
    id: clip.id,
    file,
    reference: clip.reference,
    category: clip.category,
    lang: clip.lang,
    voice: clip.voice,
    rate: clip.rate,
    smoke: clip.smoke === true,
    seconds: Math.round((samples.length / SAMPLE_RATE) * 1000) / 1000,
    bytes,
    sha256
  }
}

function noiseFor(kind, length, seed) {
  if (kind === 'pink') return pinkNoise(length, seed)
  if (kind === 'cafe') return cafeBed(length, seed)
  throw new Error(`Unknown noise kind ${kind}.`)
}

export async function buildCorpus(outDir) {
  const block = generationBlock(process.platform, await commandOk('ffmpeg', ['-version']))
  if (block) {
    const error = new Error(block)
    error.code = 'ASR_BENCH_SKIP'
    throw error
  }
  const clipDir = join(outDir, 'clips')
  rmSync(clipDir, { recursive: true, force: true })
  mkdirSync(clipDir, { recursive: true })
  const work = mkdtempSync(join(tmpdir(), 'asr-bench-say-'))
  const records = []
  const spoken = new Map()
  try {
    for (const clip of BASE_CLIPS) {
      const samples = await speak(partsOf(clip), work)
      assertDuration(samples.length / SAMPLE_RATE, clip.id)
      spoken.set(clip.id, samples)
      const file = `clips/${clip.id}.opus`
      const dest = join(outDir, file)
      await encodeOpus(samples, dest)
      const bytes = readFileSync(dest)
      records.push(clipRecord(clip, samples, file, bytes.length, createHash('sha256').update(bytes).digest('hex')))
    }
    for (const sourceId of NOISE_SOURCES) {
      const source = BASE_CLIPS.find((clip) => clip.id === sourceId)
      const base = spoken.get(sourceId)
      if (!source || !base) throw new Error(`Noise source ${sourceId} was not generated.`)
      for (const variant of NOISE_VARIANTS) {
        const mixed = mixAtSnr(base, noiseFor(variant.kind, base.length, variant.seed), variant.snrDb)
        const id = `${sourceId}-${variant.suffix}`
        assertDuration(mixed.length / SAMPLE_RATE, id)
        const file = `clips/${id}.opus`
        const dest = join(outDir, file)
        await encodeOpus(mixed, dest)
        const bytes = readFileSync(dest)
        records.push(
          clipRecord(
            {
              ...source,
              id,
              category: variant.category,
              smoke: false,
              voice: source.voice,
              rate: source.rate
            },
            mixed,
            file,
            bytes.length,
            createHash('sha256').update(bytes).digest('hex')
          )
        )
      }
    }
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
  records.sort((a, b) => a.id.localeCompare(b.id))
  const totalBytes = records.reduce((sum, row) => sum + row.bytes, 0)
  const manifest = {
    version: 1,
    sampleRate: SAMPLE_RATE,
    noiseSkipped: null,
    totalBytes,
    clips: records
  }
  writeFileSync(join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  return manifest
}

async function main() {
  const outArg = process.argv.indexOf('--out')
  const outDir = outArg >= 0 ? process.argv[outArg + 1] : join(repoRoot, 'test-fixtures/asr-bench')
  if (!outDir) throw new Error('--out needs a directory.')
  try {
    const manifest = await buildCorpus(outDir)
    console.log(`clips ${manifest.clips.length} bytes ${manifest.totalBytes}`)
  } catch (error) {
    if (error && error.code === 'ASR_BENCH_SKIP') {
      console.error(error.message)
      process.exitCode = 2
      return
    }
    throw error
  }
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
