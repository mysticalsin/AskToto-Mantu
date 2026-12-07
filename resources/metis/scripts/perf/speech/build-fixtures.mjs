/**
 * Synthetic 16 kHz mono speech fixtures. Sources are pinned smoke WAVs, macOS say, or generated beds.
 * Never reads a user folder.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const RATE = 16_000
const REPO_ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)))
const SMOKE_DIR = join(REPO_ROOT, 'resources', 'asr', 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8', 'test_wavs')
const SMOKE_NAMES = ['en.wav', 'fr.wav', 'es.wav', 'de.wav']
const BLOCKED = ['CloudStorage', 'Application Support', 'OneDrive', 'Keychains', 'Métis Meetings', 'AskToto Meetings']

export const FIXTURE_SENTENCES = [
  'The northwind pilot asked for a status on the cedar lane rollout.',
  'Please spell the fictitious account as Northwind Cedar.',
  'A short yes from the cedar desk.',
  'Noted for the northwind ledger.'
]

export const COMPOSITION_NAMES = [
  'turns-2ch.wav',
  'monologue-20s.wav',
  'short-replies.wav',
  'noisy-bed.wav',
  'dictation-2s.wav',
  'dictation-5s.wav',
  'dictation-12s.wav'
]

const BED_NAMES = ['silence.wav', 'tone-1k.wav', 'white.wav', 'pink.wav']

function refuse(path) {
  const text = `${path} ${resolve(path)}`
  if (text.includes(`${join('Documents', 'brain')}`)) throw new Error('refusing user folder')
  for (const marker of BLOCKED) {
    if (text.includes(marker)) throw new Error('refusing user folder')
  }
}

function mulberry32(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function concat(parts) {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Float32Array(total)
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

function rms(samples) {
  let sum = 0
  for (const sample of samples) sum += sample * sample
  return samples.length === 0 ? 0 : Math.sqrt(sum / samples.length)
}

function scaleToRms(samples, target) {
  const current = rms(samples)
  const gain = current === 0 ? 0 : target / current
  const out = new Float32Array(samples.length)
  for (let i = 0; i < samples.length; i++) out[i] = samples[i] * gain
  return out
}

function loopFill(clips, samplesNeeded) {
  const out = new Float32Array(samplesNeeded)
  let filled = 0
  let index = 0
  let offset = 0
  while (filled < samplesNeeded) {
    const clip = clips[index % clips.length]
    const take = Math.min(clip.length - offset, samplesNeeded - filled)
    out.set(clip.subarray(offset, offset + take), filled)
    filled += take
    offset += take
    if (offset >= clip.length) {
      index += 1
      offset = 0
    }
  }
  return out
}

function generatedSpeech(seconds, seed) {
  const rng = mulberry32(seed)
  const n = Math.round(RATE * seconds)
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const syllable = 0.45 + 0.55 * Math.sin((2 * Math.PI * 4 * i) / RATE)
    const word = 0.35 + 0.65 * Math.max(0, Math.sin((2 * Math.PI * 2.5 * i) / RATE))
    out[i] = (rng() * 2 - 1) * syllable * word
  }
  return scaleToRms(out, 0.12)
}

function whiteNoise(n, seed) {
  const rng = mulberry32(seed)
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) out[i] = rng() * 2 - 1
  return out
}

function pinkNoise(n, seed) {
  const rng = mulberry32(seed)
  const out = new Float32Array(n)
  let b0 = 0
  let b1 = 0
  let b2 = 0
  for (let i = 0; i < n; i++) {
    const white = rng() * 2 - 1
    b0 = 0.99765 * b0 + white * 0.099046
    b1 = 0.963 * b1 + white * 0.2965164
    b2 = 0.57 * b2 + white * 1.0526913
    out[i] = b0 + b1 + b2 + white * 0.1848
  }
  return out
}

function tone(seconds, freq) {
  const n = Math.round(RATE * seconds)
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) out[i] = Math.sin((2 * Math.PI * freq * i) / RATE) * 0.2
  return out
}

function center(samples) {
  let mean = 0
  for (const sample of samples) mean += sample
  mean /= samples.length || 1
  const out = new Float32Array(samples.length)
  for (let i = 0; i < samples.length; i++) out[i] = samples[i] - mean
  return out
}

/** Centered pink noise at RMS 0.05. Always at least 6 s, so the steady-bed re-check has a full window. */
export function steadyNonSpeechBed(seconds = 6) {
  const span = Number.isFinite(seconds) ? Math.max(6, seconds) : 6
  const n = Math.round(RATE * span)
  return scaleToRms(center(pinkNoise(n, 5)), 0.05)
}

export function writeWavPcm16(filePath, samples) {
  const dataBytes = samples.length * 2
  const buffer = Buffer.alloc(44 + dataBytes)
  buffer.write('RIFF', 0)
  buffer.writeUInt32LE(36 + dataBytes, 4)
  buffer.write('WAVE', 8)
  buffer.write('fmt ', 12)
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(RATE, 24)
  buffer.writeUInt32LE(RATE * 2, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36)
  buffer.writeUInt32LE(dataBytes, 40)
  for (let i = 0; i < samples.length; i++) {
    const sample = Number.isFinite(samples[i]) ? Math.max(-1, Math.min(1, samples[i])) : 0
    const int = Math.max(-32768, Math.min(32767, Math.round(sample * 32768)))
    buffer.writeInt16LE(int, 44 + i * 2)
  }
  writeFileSync(filePath, buffer)
}

export function readWavPcm16(filePath) {
  const buf = readFileSync(filePath)
  if (buf.length < 12 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('wav header is incomplete or not a wav')
  }
  let offset = 12
  let audioFormat = 0
  let channels = 0
  let sampleRate = 0
  let bits = 0
  let data = null
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4)
    const size = buf.readUInt32LE(offset + 4)
    const start = offset + 8
    if (start + size > buf.length) throw new Error('wav chunk is truncated')
    if (id === 'fmt ') {
      audioFormat = buf.readUInt16LE(start)
      channels = buf.readUInt16LE(start + 2)
      sampleRate = buf.readUInt32LE(start + 4)
      bits = buf.readUInt16LE(start + 14)
    } else if (id === 'data') {
      data = buf.subarray(start, start + size)
    }
    offset = start + size + (size % 2)
  }
  if (!data || audioFormat !== 1 || channels !== 1 || bits !== 16 || sampleRate !== RATE) {
    throw new Error('wav must be 16 kHz mono 16-bit PCM')
  }
  const samples = new Float32Array(data.length / 2)
  for (let i = 0; i < samples.length; i++) samples[i] = buf.readInt16LE(data.byteOffset + i * 2) / 32768
  return { sampleRate, samples }
}

function span(channel, onset, samples) {
  return { channel, onsetSec: onset / RATE, offsetSec: (onset + samples) / RATE }
}

function turns(clips) {
  const gaps = [0.3, 0.8, 1.5]
  const pieces = []
  const speech = []
  let at = 0
  for (let i = 0; i < 6; i++) {
    const samples = scaleToRms(loopFill(clips, Math.round(1.2 * RATE)), 0.12)
    pieces.push(samples)
    speech.push(span(i % 2 === 0 ? 'you' : 'them', at, samples.length))
    at += samples.length
    if (i < 5) {
      const gap = Math.round(RATE * gaps[i % 3])
      pieces.push(new Float32Array(gap))
      at += gap
    }
  }
  return { samples: concat(pieces), speech }
}

function monologue(clips) {
  const samples = scaleToRms(loopFill(clips, 20 * RATE), 0.12)
  return { samples, speech: [span('mono', 0, samples.length)] }
}

function shortReplies(clips) {
  const lengths = [0.2, 0.3, 0.4, 0.5]
  const pieces = []
  const speech = []
  let at = 0
  for (let i = 0; i < lengths.length; i++) {
    const samples = scaleToRms(loopFill(clips, Math.round(lengths[i] * RATE)), 0.12)
    pieces.push(samples)
    speech.push(span('you', at, samples.length))
    at += samples.length
    if (i < lengths.length - 1) {
      const gap = Math.round(0.9 * RATE)
      pieces.push(new Float32Array(gap))
      at += gap
    }
  }
  return { samples: concat(pieces), speech }
}

function dictation(clips, seconds) {
  const samples = scaleToRms(loopFill(clips, seconds * RATE), 0.12)
  return { samples, speech: [span('mono', 0, samples.length)] }
}

function noisyBed(clips) {
  const speech = scaleToRms(loopFill(clips, RATE), 0.15)
  const noise = scaleToRms(center(pinkNoise(speech.length + RATE, 11)), 0.15 / Math.sqrt(10))
  const mixed = new Float32Array(noise.length)
  mixed.set(noise)
  for (let i = 0; i < speech.length; i++) mixed[Math.round(0.5 * RATE) + i] += speech[i]
  return { samples: mixed, speech: [span('you', Math.round(0.5 * RATE), speech.length)] }
}

function ffmpegBin() {
  const arch = process.arch === 'arm64' ? 'darwin-arm64' : process.arch === 'x64' ? 'darwin-x64' : ''
  if (!arch) return null
  const candidate = join(REPO_ROOT, 'resources', 'ffmpeg', arch, 'ffmpeg')
  return existsSync(candidate) ? candidate : null
}

function convertToWav(input, output) {
  const ffmpeg = ffmpegBin()
  if (ffmpeg) {
    execFileSync(ffmpeg, ['-y', '-i', input, '-ac', '1', '-ar', '16000', '-sample_fmt', 's16', output], {
      stdio: 'ignore'
    })
    return existsSync(output)
  }
  if (process.platform !== 'darwin') return false
  execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', input, output], { stdio: 'ignore' })
  return existsSync(output)
}

async function defaultSay(sentence) {
  if (process.platform !== 'darwin' || !FIXTURE_SENTENCES.includes(sentence)) return null
  const dir = mkdtempSync(join(tmpdir(), 'speech-say-'))
  try {
    refuse(dir)
    const aiff = join(dir, 'clip.aiff')
    const wav = join(dir, 'clip.wav')
    execFileSync('say', ['-o', aiff, sentence], { stdio: 'ignore' })
    if (!convertToWav(aiff, wav)) return null
    return readWavPcm16(wav).samples
  } catch {
    return null
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function allowedSmoke(smokeDir) {
  if (smokeDir === null) return null
  const candidate = smokeDir === undefined ? SMOKE_DIR : smokeDir
  if (smokeDir !== undefined) {
    refuse(candidate)
    let got = resolve(candidate)
    let want = resolve(SMOKE_DIR)
    try {
      got = realpathSync(got)
    } catch {
      throw new Error('refusing smoke dir outside the pinned repo test wavs')
    }
    try {
      want = realpathSync(want)
    } catch {
      throw new Error('refusing smoke dir outside the pinned repo test wavs')
    }
    if (got !== want) throw new Error('refusing smoke dir outside the pinned repo test wavs')
  }
  return existsSync(candidate) ? candidate : null
}

async function speechLibrary(options, smokeDir) {
  if (Array.isArray(options.speechClips) && options.speechClips.length > 0) {
    const clips = options.speechClips.filter((clip) => clip?.length > 0).map((clip) => Float32Array.from(clip))
    if (clips.length === 0) throw new Error('refusing empty speech clips')
    return { clips, speechSource: 'injected' }
  }
  const clips = []
  let said = false
  let smoked = false
  if (options.runSay !== false) {
    const say = typeof options.say === 'function' ? options.say : defaultSay
    for (const sentence of FIXTURE_SENTENCES) {
      const pcm = await say(sentence)
      if (pcm instanceof Float32Array && pcm.length > 0) {
        clips.push(Float32Array.from(pcm))
        said = true
      }
    }
  }
  if (smokeDir) {
    for (const name of SMOKE_NAMES) {
      const filePath = join(smokeDir, name)
      if (!existsSync(filePath)) continue
      try {
        clips.push(readWavPcm16(filePath).samples)
        smoked = true
      } catch {
        // A pinned file that is not 16 kHz mono is skipped. Nothing is invented in its place.
      }
    }
  }
  if (clips.length === 0) {
    return { clips: [1, 2, 3, 4].map((seed) => generatedSpeech(1.2, seed)), speechSource: 'generated' }
  }
  const speechSource = said && smoked ? 'mixed' : said ? 'say' : 'smoke'
  return { clips, speechSource }
}

function sha256(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex')
}

export async function buildFixtures(outDir, options = {}) {
  if (typeof outDir !== 'string' || !isAbsolute(outDir)) throw new Error('fixture output must be an absolute path')
  refuse(outDir)
  const smokeDir = allowedSmoke(options.smokeDir)
  const library = await speechLibrary(options, smokeDir)
  mkdirSync(outDir, { recursive: true })
  const beds = [
    ['silence.wav', new Float32Array(RATE), []],
    ['tone-1k.wav', tone(1, 1000), []],
    ['white.wav', scaleToRms(center(whiteNoise(RATE, 3)), 0.05), []],
    ['pink.wav', scaleToRms(center(pinkNoise(RATE, 5)), 0.05), []]
  ]
  const made = [
    ['turns-2ch.wav', turns(library.clips)],
    ['monologue-20s.wav', monologue(library.clips)],
    ['short-replies.wav', shortReplies(library.clips)],
    ['noisy-bed.wav', noisyBed(library.clips)],
    ['dictation-2s.wav', dictation(library.clips, 2)],
    ['dictation-5s.wav', dictation(library.clips, 5)],
    ['dictation-12s.wav', dictation(library.clips, 12)]
  ]
  const files = []
  for (const [name, samples, speech] of beds) {
    const filePath = join(outDir, name)
    writeWavPcm16(filePath, samples)
    const bytes = readFileSync(filePath).length
    files.push({ name, sha256: sha256(filePath), bytes, speech })
  }
  for (const [name, built] of made) {
    const filePath = join(outDir, name)
    writeWavPcm16(filePath, built.samples)
    const bytes = readFileSync(filePath).length
    files.push({ name, sha256: sha256(filePath), bytes, speech: built.speech })
  }
  const manifest = { sampleRate: RATE, speechSource: library.speechSource, files }
  writeFileSync(join(outDir, 'fixtures.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  return manifest
}

export function validateFixtureManifest(dir) {
  const errors = []
  let manifest
  try {
    manifest = JSON.parse(readFileSync(join(dir, 'fixtures.json'), 'utf8'))
  } catch {
    return { ok: false, errors: ['fixtures.json unreadable'] }
  }
  if (!manifest || !Array.isArray(manifest.files)) return { ok: false, errors: ['files missing'] }
  const names = new Set(manifest.files.map((file) => file.name))
  for (const name of [...BED_NAMES, ...COMPOSITION_NAMES]) {
    if (!names.has(name)) errors.push(`missing ${name}`)
  }
  for (const file of manifest.files) {
    if (typeof file.name !== 'string' || file.name.includes('/') || file.name.includes('\\')) {
      errors.push('fixture name must be a bare file name')
      continue
    }
    const wavPath = join(dir, file.name)
    if (!existsSync(wavPath)) {
      errors.push(`missing wav ${file.name}`)
      continue
    }
    const buf = readFileSync(wavPath)
    if (createHash('sha256').update(buf).digest('hex') !== file.sha256) errors.push(`sha256 mismatch ${file.name}`)
    if (buf.length !== file.bytes) errors.push(`size mismatch ${file.name}`)
    if (!COMPOSITION_NAMES.includes(file.name)) continue
    if (!Array.isArray(file.speech) || file.speech.length === 0) {
      errors.push(`onset missing ${file.name}`)
      continue
    }
    for (const item of file.speech) {
      if (!(Number(item?.offsetSec) > Number(item?.onsetSec))) errors.push(`onset invalid ${file.name}`)
    }
  }
  return { ok: errors.length === 0, errors }
}

function runningAsCli() {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (runningAsCli()) {
  const outDir = process.argv[2]
  const skipSay = process.env.SPEECH_FIXTURES_SKIP_SAY === '1'
  const skipSmoke = process.env.SPEECH_FIXTURES_SKIP_SMOKE === '1'
  buildFixtures(outDir, { runSay: !skipSay, smokeDir: skipSmoke ? null : undefined })
    .then((manifest) => {
      console.log(`fixtures ${manifest.files.length} source ${manifest.speechSource}`)
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : 'fixture build failed')
      process.exitCode = 1
    })
}
