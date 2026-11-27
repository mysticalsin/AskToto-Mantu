/**
 * Measure Parakeet TDT 0.6B v3 on this machine and print which on-device model fits.
 * Whisper is included only when WHISPER_ELAPSED_MS and WHISPER_WORD_ACCURACY are supplied;
 * this probe does not download a second model. No transcript is written to disk.
 */
import { readFileSync } from 'node:fs'
import { cpus, totalmem } from 'node:os'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { listeningAsrThreads, marketedRamGB } from '../src/shared/device-budget.ts'
import { asrWordAccuracy, verifyDeviceAsrFit } from '../src/shared/device-asr-fit.ts'
import { parakeetOfflineConfig } from '../src/shared/parakeet-session.ts'
import { FIXTURE_TRANSCRIPT, recognitionMatchesFixture, resampleToHostRate } from '../src/main/features/components/speech-pack/fixture-audio.ts'

const ROOT = process.env.METIS_ROOT ?? join(dirname(fileURLToPath(import.meta.url)), '..')
const MODEL = join(ROOT, 'resources/asr/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8')
const WAV = join(MODEL, 'test_wavs/en.wav')
function readWav(path: string): { samples: Float32Array; sampleRate: number } {
  const buf = readFileSync(path)
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('fixture is not a wav file')
  }
  let offset = 12
  let sampleRate = 0
  let channels = 0
  let bits = 0
  let data: Buffer | null = null
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4)
    const size = buf.readUInt32LE(offset + 4)
    const start = offset + 8
    if (id === 'fmt ') {
      channels = buf.readUInt16LE(start + 2)
      sampleRate = buf.readUInt32LE(start + 4)
      bits = buf.readUInt16LE(start + 14)
    } else if (id === 'data') {
      data = buf.subarray(start, start + size)
    }
    offset = start + size + (size % 2)
  }
  if (!data || channels !== 1 || bits !== 16 || sampleRate <= 0) {
    throw new Error(`fixture must be mono 16-bit wav, got ${channels}ch ${bits}-bit ${sampleRate}Hz`)
  }
  const samples = new Float32Array(data.length / 2)
  for (let i = 0; i < samples.length; i += 1) samples[i] = data.readInt16LE(i * 2) / 32768
  return { samples, sampleRate }
}

const require = createRequire(join(ROOT, 'package.json'))
const sherpa = require('sherpa-onnx-node')
const decoded = readWav(WAV)
const samples = resampleToHostRate(decoded.samples, decoded.sampleRate)
const sampleRate = 16_000
const threads = listeningAsrThreads(cpus().length, marketedRamGB(totalmem()))
const loadStarted = performance.now()
const recognizer = new sherpa.OfflineRecognizer(
  parakeetOfflineConfig(
    {
      encoder: join(MODEL, 'encoder.int8.onnx'),
      decoder: join(MODEL, 'decoder.int8.onnx'),
      joiner: join(MODEL, 'joiner.int8.onnx'),
      tokens: join(MODEL, 'tokens.txt')
    },
    threads
  )
)
const constructed = performance.now()
const constructMs = constructed - loadStarted
const started = constructed
const stream = recognizer.createStream()
stream.acceptWaveform({ samples, sampleRate })
await recognizer.decodeAsync(stream)
const text = String(recognizer.getResult(stream)?.text ?? '').trim()
const elapsedMs = performance.now() - started
const audioSeconds = samples.length / sampleRate
const wordAccuracy = asrWordAccuracy(text, FIXTURE_TRANSCRIPT)
const matchesFixture = recognitionMatchesFixture(text)
const probes = [
  { engine: 'parakeet' as const, audioSeconds, elapsedMs, wordAccuracy }
]
const whisperElapsed = Number(process.env.WHISPER_ELAPSED_MS)
const whisperAccuracy = Number(process.env.WHISPER_WORD_ACCURACY)
if (Number.isFinite(whisperElapsed) && whisperElapsed >= 0 && Number.isFinite(whisperAccuracy)) {
  probes.push({
    engine: 'whisper',
    audioSeconds,
    elapsedMs: whisperElapsed,
    wordAccuracy: whisperAccuracy
  })
}
const fit = verifyDeviceAsrFit({
  language: 'English',
  brokerAvailable: process.env.METIS_BROKER_AVAILABLE === '1',
  probes
})
process.stdout.write(
  `${JSON.stringify(
    {
      device: { cpuCount: cpus().length, ramGB: marketedRamGB(totalmem()), threads },
      parakeet: {
        constructMs: Math.round(constructMs),
        elapsedMs: Math.round(elapsedMs),
        audioSeconds: Number(audioSeconds.toFixed(3)),
        wordAccuracy,
        matchesFixture,
        hypothesis: text
      },
      fit
    },
    null,
    2
  )}\n`
)
