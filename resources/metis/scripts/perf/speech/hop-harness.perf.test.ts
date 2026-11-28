/**
 * Latency and CPU of each speech hop, on synthetic fixtures only.
 * Skipped unless METIS_PERF_MODEL_DIR and METIS_PERF_FIXTURES are set.
 * No transcript text is written except the parity files.
 */
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { cpus, totalmem, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type { Settings } from '@shared/ipc'
import type { AccountEntity, PersonEntity } from '@shared/brain'
import {
  clearAsrVocabularyProviders,
  registerAsrVocabularyProvider,
  resolveAsrVocabulary
} from '../../../src/main/asr-vocabulary'
import { collectLocalAsrVocabulary, ON_DEVICE_ASR_VOCABULARY_ID } from '../../../src/main/asr-vocabulary-sources'
import { loadEntityDisplayNames, writeAccount, writePerson } from '../../../src/main/brain/store'
import { createDictationMemory } from '../../../src/main/features/dictation/dictation-memory'
import { syntheticKeys } from '../../../src/main/features/dictation/__fixtures__/dictation-memory-fixtures'
import { installDictationMemory } from '../../../src/main/features/dictation/dictation-memory-registry'
import { useStorageForTests } from '../../../src/main/infra/storage/meetings-storage'
import { attachParakeetHost, type ParakeetHostPort } from '../../../src/main/parakeet-asr-host'
import { attachSpeakerEmbeddingHost, type SpeakerEmbeddingHostPort } from '../../../src/main/speaker-embedding-host'
import { WHISPER_WORKLET_SRC } from '../../../src/renderer/src/lib/whisper-worklet-src'
import { readWavPcm16, steadyNonSpeechBed } from './build-fixtures.mjs'
import {
  DICTATION_CLIP_NAMES,
  dictationMeasurePlan,
  makeDictation,
  requireDictationFixtures
} from './dictation-measure'
import { finalLatencyMs, firstPartialMs, percentile, queueWaits } from './report.mjs'
import { translationWaits } from './translation-waits'

vi.mock('electron', () => {
  const root = process.env.ASKTOTO_USERDATA || process.env.TMPDIR || '/tmp'
  return {
    app: {
      isPackaged: false,
      getAppPath: () => process.cwd(),
      getName: () => 'Metis',
      getPath: (name: string) => (name === 'userData' || name === 'home' ? root : `${root}/${String(name)}`)
    },
    safeStorage: {
      isEncryptionAvailable: () => false,
      encryptString: (value: string) => Buffer.from(value),
      decryptString: (value: Buffer) => Buffer.from(value).toString()
    }
  }
})

const MODEL = process.env.METIS_PERF_MODEL_DIR
const FIXTURES = process.env.METIS_PERF_FIXTURES
const SPEAKER = process.env.METIS_PERF_SPEAKER_MODEL
const REPEATS = Math.max(1, Number(process.env.METIS_PERF_REPEATS || '5') || 5)
const require = createRequire(import.meta.url)
const RATE = 16_000

interface DecodeStats {
  capture: boolean
  decodes: number[]
  accepted: number[]
  coldMs: number | null
  embedColdMs: number | null
  embedMs: number[]
}

const stats: DecodeStats = {
  capture: true,
  decodes: [],
  accepted: [],
  coldMs: null,
  embedColdMs: null,
  embedMs: []
}

function instrumentRecognizer(real: { OfflineRecognizer: new (config: unknown) => RecognizerLike }) {
  function OfflineRecognizer(config: unknown) {
    const started = performance.now()
    const rec = new real.OfflineRecognizer(config)
    if (stats.coldMs === null) stats.coldMs = performance.now() - started
    const decodeAsync = rec.decodeAsync.bind(rec)
    const createStream = rec.createStream.bind(rec)
    rec.decodeAsync = async (stream: unknown) => {
      const capture = stats.capture
      const t0 = performance.now()
      await decodeAsync(stream)
      if (capture) stats.decodes.push(performance.now() - t0)
    }
    rec.createStream = () => {
      const stream = createStream()
      const accept = stream.acceptWaveform.bind(stream)
      stream.acceptWaveform = (payload: { samples?: Float32Array }) => {
        if (stats.capture) stats.accepted.push(payload?.samples?.length ?? 0)
        return accept(payload)
      }
      return stream
    }
    return rec
  }
  return new Proxy(real, {
    get(target, key) {
      if (key === 'OfflineRecognizer') return OfflineRecognizer
      const value = (target as unknown as Record<string, unknown>)[key as string]
      return typeof value === 'function' ? value.bind(target) : value
    }
  })
}

interface RecognizerLike {
  decodeAsync: (stream: unknown) => Promise<unknown>
  createStream: () => { acceptWaveform: (payload: { samples?: Float32Array }) => unknown }
}

function instrumentExtractor(real: { SpeakerEmbeddingExtractor: new (config: unknown) => ExtractorLike }) {
  function SpeakerEmbeddingExtractor(config: unknown) {
    const started = performance.now()
    const extractor = new real.SpeakerEmbeddingExtractor(config)
    if (stats.embedColdMs === null) stats.embedColdMs = performance.now() - started
    const compute = extractor.compute.bind(extractor)
    extractor.compute = async (stream: unknown, copy: boolean) => {
      const t0 = performance.now()
      const value = await compute(stream, copy)
      stats.embedMs.push(performance.now() - t0)
      return value
    }
    return extractor
  }
  return new Proxy(real, {
    get(target, key) {
      if (key === 'SpeakerEmbeddingExtractor') return SpeakerEmbeddingExtractor
      const value = (target as unknown as Record<string, unknown>)[key as string]
      return typeof value === 'function' ? value.bind(target) : value
    }
  })
}

interface ExtractorLike {
  compute: (stream: unknown, copy: boolean) => Promise<unknown>
  createStream: () => unknown
}

let sherpa: ReturnType<typeof instrumentRecognizer> | null = null
function loadSherpa() {
  if (!sherpa) sherpa = instrumentRecognizer(require('sherpa-onnx-node'))
  return sherpa
}

let speakerNative: ReturnType<typeof instrumentExtractor> | null = null
function loadSpeaker() {
  if (!speakerNative) speakerNative = instrumentExtractor(require('sherpa-onnx-node'))
  return speakerNative
}

class HostPort extends EventEmitter implements ParakeetHostPort, SpeakerEmbeddingHostPort {
  readonly #waiting = new Map<string, (message: Record<string, unknown>) => void>()
  postMessage(message: Record<string, unknown>): void {
    this.#waiting.get(String(message.id))?.(message)
  }
  start(): void {}
  request(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const id = `r${this.#waiting.size}-${Math.random().toString(36).slice(2)}`
    return new Promise((resolvePort) => {
      this.#waiting.set(id, resolvePort)
      this.emit('message', { data: { ...body, id } })
    })
  }
}

function modelFiles(dir: string) {
  return {
    encoder: join(dir, 'encoder.int8.onnx'),
    decoder: join(dir, 'decoder.int8.onnx'),
    joiner: join(dir, 'joiner.int8.onnx'),
    tokens: join(dir, 'tokens.txt')
  }
}

function workletClass() {
  class AudioWorkletProcessor {
    port: { onmessage: ((event: { data?: unknown }) => void) | null; postMessage: (msg: unknown) => void }
    constructor() {
      this.port = { onmessage: null, postMessage() {} }
    }
  }
  const factory = new Function(
    'AudioWorkletProcessor',
    'registerProcessor',
    'sampleRate',
    WHISPER_WORKLET_SRC + '\nreturn WhisperWorklet\n'
  )
  return factory(AudioWorkletProcessor, () => undefined, 48_000) as new (options: unknown) => {
    port: { postMessage: (message: { audio?: Float32Array; partial?: boolean }) => void }
    process: (inputs: Float32Array[][]) => boolean
  }
}

let Worklet: ReturnType<typeof workletClass> | null = null

/** Replay 16 kHz audio through the real worklet source, 128 samples at a time at 48 kHz. */
export function replayWorklet(samples16: Float32Array): {
  emits: Array<{ partial: boolean; audio: Float32Array; atMs: number }>
  cpuMs: number
  audioSec: number
} {
  if (!Worklet) Worklet = workletClass()
  const up = new Float32Array(samples16.length * 3)
  for (let i = 0; i < samples16.length; i++) {
    up[i * 3] = samples16[i]!
    up[i * 3 + 1] = samples16[i]!
    up[i * 3 + 2] = samples16[i]!
  }
  const processor = new Worklet({ processorOptions: { sourceSampleRate: 48_000 } })
  const emits: Array<{ partial: boolean; audio: Float32Array; atMs: number }> = []
  let fed = 0
  processor.port.postMessage = (message) => {
    if (!message?.audio) return
    emits.push({
      partial: message.partial === true,
      audio: message.audio,
      atMs: (fed / 48_000) * 1000
    })
  }
  const started = performance.now()
  for (let offset = 0; offset < up.length; offset += 128) {
    const frame = up.subarray(offset, Math.min(up.length, offset + 128))
    fed = offset + frame.length
    processor.process([[frame]])
  }
  const cpuMs = performance.now() - started
  return { emits, cpuMs, audioSec: samples16.length / RATE }
}

/** Pink bed with no speech. An emit means the partial gate stopped the per-quantum re-check. */
export function measureSteadyBed(repeats: number): Array<Record<string, unknown>> {
  const n = Math.max(0, Math.floor(Number.isFinite(repeats) ? repeats : 0))
  if (n === 0) return []
  const bed = steadyNonSpeechBed(6)
  const rows: Array<Record<string, unknown>> = []
  for (let repeat = 1; repeat <= n; repeat++) {
    const replay = replayWorklet(bed)
    if (replay.emits.length !== 0) throw new Error('steady bed emitted; re-check was not measured')
    const fedSec = replay.audioSec
    rows.push({
      kind: 'worklet',
      fixture: 'steady-bed',
      repeat,
      worklet_ms_per_audio_s: fedSec === 0 ? null : replay.cpuMs / fedSec
    })
  }
  return rows
}

function isolateChannel(samples: Float32Array, speech: SpeechSpan[], channel: string): Float32Array {
  const out = new Float32Array(samples.length)
  for (const span of speech) {
    if (span.channel !== channel) continue
    const start = Math.max(0, Math.round(span.onsetSec * RATE))
    const end = Math.min(samples.length, Math.round(span.offsetSec * RATE))
    if (end > start) out.set(samples.subarray(start, end), start)
  }
  return out
}

interface SpeechSpan {
  channel: string
  onsetSec: number
  offsetSec: number
}

function anchors(speech: SpeechSpan[], audio: Float32Array, atMs: number) {
  const start = atMs - (audio.length / RATE) * 1000
  const inside = speech.filter((span) => span.offsetSec * 1000 > start && span.onsetSec * 1000 < atMs)
  if (inside.length === 0) return { onsetMs: Math.max(0, start), offsetMs: atMs }
  return {
    onsetMs: Math.min(...inside.map((span) => span.onsetSec * 1000)),
    offsetMs: Math.max(...inside.map((span) => span.offsetSec * 1000))
  }
}

function person(name: string): PersonEntity {
  return {
    schema_version: 2,
    id: '',
    aliases: [],
    name,
    role: null,
    account: null,
    meetings: [],
    quotes: [],
    stance_trail: [],
    commitments: []
  }
}

function account(name: string): AccountEntity {
  return {
    schema_version: 2,
    id: '',
    aliases: [],
    name,
    sector: 'other',
    sector_confidence: 'INFERRED',
    strategic: false,
    people: [],
    deals: [],
    meetings: [],
    win_reasons: [],
    loss_reasons: []
  }
}

function pcmBuffer(samples: Float32Array): ArrayBuffer {
  return new Float32Array(samples).buffer
}

describe.skipIf(!MODEL || !FIXTURES)('speech hop harness', () => {
  const kept: string[] = []
  let outPath = ''
  let activeSettings: Settings = { meetingsFolder: '', encryptTranscripts: false } as Settings
  let warmVocab = 0
  let memoryDispose: (() => Promise<void>) | null = null

  function record(row: Record<string, unknown>): void {
    delete row.text
    delete row.transcript
    appendFileSync(outPath, `${JSON.stringify(row)}\n`)
  }

  afterAll(async () => {
    installDictationMemory(null)
    clearAsrVocabularyProviders()
    if (memoryDispose) await memoryDispose()
    for (const dir of kept) rmSync(dir, { recursive: true, force: true })
  })

  it('measures every hop on the synthetic fixtures', async () => {
    const modelDir = resolve(MODEL as string)
    const fixtureDir = resolve(FIXTURES as string)
    const files = modelFiles(modelDir)
    for (const file of Object.values(files)) expect(statSync(file).size).toBeGreaterThan(32)
    const manifest = JSON.parse(readFileSync(join(fixtureDir, 'fixtures.json'), 'utf8')) as {
      speechSource: string
      files: Array<{ name: string; speech: SpeechSpan[] }>
    }
    outPath = process.env.METIS_PERF_OUT || join(process.cwd(), 'perf-out', 'speech-hops.jsonl')
    mkdirSync(dirname(outPath), { recursive: true })
    writeFileSync(outPath, '')
    const chip = cpus()[0]?.model || 'unknown'
    record({ kind: 'machine', chip, cores: cpus().length, ram_gb: Math.round(totalmem() / 1024 ** 3) })
    record({ kind: 'fixtures', speech_source: manifest.speechSource, repeats: REPEATS })
    console.log(
      `machine ${chip} cores ${cpus().length} ram ${Math.round(totalmem() / 1024 ** 3)} source ${manifest.speechSource}`
    )

    useStorageForTests()
    const brainRoot = mkdtempSync(join(tmpdir(), 'speech-brain-'))
    kept.push(brainRoot)
    clearAsrVocabularyProviders()
    const memoryRoot = mkdtempSync(join(tmpdir(), 'speech-dictionary-'))
    kept.push(memoryRoot)
    const memory = createDictationMemory({
      rootDir: () => memoryRoot,
      keys: syntheticKeys(),
      partition: () => 'a'.repeat(32),
      enabled: () => true,
      atRest: () => 'allowed',
      now: () => Date.now()
    })
    memoryDispose = () => memory.dispose()
    installDictationMemory(memory)
    for (const preferred of ['Northwind', 'Cedar Lane', 'Northwind Ledger']) {
      await memory.dictionaryAdd({ preferred })
    }
    registerAsrVocabularyProvider(ON_DEVICE_ASR_VOCABULARY_ID, {
      getTerms: () =>
        collectLocalAsrVocabulary({
          requireAuth: () => true,
          getSettings: () => ({ asrEntityBias: true, asrCorrections: [{ to: 'Northwind' }] }),
          readBrainNames: async () => (await loadEntityDisplayNames(activeSettings)).names
        })
    })

    async function seed(count: number): Promise<void> {
      const folder = mkdtempSync(join(brainRoot, `n${count}-`))
      activeSettings = { meetingsFolder: folder, encryptTranscripts: false } as Settings
      const people = Math.ceil(count / 2)
      for (let i = 0; i < people; i++) await writePerson(activeSettings, `person-${i}`, person(`Northwind Person ${i}`))
      for (let i = people; i < count; i++) {
        await writeAccount(activeSettings, `account-${i}`, account(`Northwind Account ${i}`))
      }
    }

    const vocabWarm = new Map<number, number[]>()
    for (const count of [0, 300, 1500]) {
      await seed(count)
      const coldAt = performance.now()
      await resolveAsrVocabulary()
      record({ kind: 'vocab', entities: count, cache: 'cold', vocab_ms: performance.now() - coldAt })
      const warms: number[] = []
      for (let i = 0; i < REPEATS; i++) {
        const warmAt = performance.now()
        await resolveAsrVocabulary()
        const ms = performance.now() - warmAt
        warms.push(ms)
        record({ kind: 'vocab', entities: count, cache: 'warm', vocab_ms: ms })
      }
      vocabWarm.set(count, warms)
      console.log(`vocab entities ${count} cold recorded warm n ${warms.length}`)
    }
    warmVocab = percentile(vocabWarm.get(300) ?? [], 50) ?? 0

    const port = new HostPort()
    attachParakeetHost(port, { loadSherpa })
    const speakerPort = new HostPort()
    if (SPEAKER) attachSpeakerEmbeddingHost(speakerPort, { loadSherpa: loadSpeaker })
    stats.decodes = []
    const warmAt = performance.now()
    const warmed = await port.request({ type: 'warmup', files })
    expect(warmed.type).not.toBe('error')
    record({ kind: 'recognizer', host_cold_ms: stats.coldMs, warmup_ms: performance.now() - warmAt })
    console.log(`recognizer cold ${stats.coldMs ?? 'UNKNOWN'}`)
    if (SPEAKER) {
      const embedWarm = await speakerPort.request({ type: 'warmup', model: SPEAKER })
      expect(embedWarm.type).not.toBe('error')
      record({ kind: 'extractor', host_cold_ms: stats.embedColdMs })
    }

    async function embedOf(samples: Float32Array): Promise<number> {
      if (!SPEAKER) return 0
      stats.embedMs = []
      const response = await speakerPort.request({ type: 'embed', model: SPEAKER, pcm: pcmBuffer(samples) })
      if (response.type === 'error') throw new Error(String(response.message))
      return stats.embedMs[stats.embedMs.length - 1] ?? 0
    }

    async function decode(samples: Float32Array): Promise<{
      text: string
      decodeMs: number
      pathMs: number
      retries: number
      padShare: number | null
      cpuMs: number
    }> {
      stats.capture = true
      stats.decodes = []
      stats.accepted = []
      const cpu0 = process.cpuUsage()
      const response = await port.request({ type: 'transcribe', files, pcm: pcmBuffer(samples) })
      const cpu = process.cpuUsage(cpu0)
      if (response.type === 'error') throw new Error(String(response.message))
      const pathMs = stats.decodes.reduce((sum, value) => sum + value, 0)
      const padded = stats.accepted[0]
      const padShare = padded && samples.length ? (padded - samples.length) / samples.length : null
      return {
        text: String(response.text ?? ''),
        decodeMs: stats.decodes[0] ?? 0,
        pathMs,
        retries: Math.max(0, stats.decodes.length - 1),
        padShare,
        cpuMs: (cpu.user + cpu.system) / 1000
      }
    }

    const liveNames = ['turns-2ch.wav', 'monologue-20s.wav', 'short-replies.wav', 'noisy-bed.wav']
    for (const name of liveNames) {
      const entry = manifest.files.find((file) => file.name === name)
      if (!entry) throw new Error(`missing fixture ${name}`)
      const samples = readWavPcm16(join(fixtureDir, name)).samples
      const channels = entry.speech.some((span) => span.channel === 'them') ? ['you', 'them'] : ['mono']
      for (let repeat = 1; repeat <= REPEATS; repeat++) {
        const parity: Array<{ channel: string; partial: boolean; text: string }> = []
        const windows: Array<{
          channel: string
          partial: boolean
          audio: Float32Array
          atMs: number
          onsetMs: number
          offsetMs: number
        }> = []
        let cpuMs = 0
        for (const channel of channels) {
          const pcm = channel === 'mono' ? samples : isolateChannel(samples, entry.speech, channel)
          const replay = replayWorklet(pcm)
          cpuMs += replay.cpuMs
          for (const emit of replay.emits) {
            const mark = anchors(entry.speech, emit.audio, emit.atMs)
            windows.push({ channel, partial: emit.partial, audio: emit.audio, atMs: emit.atMs, ...mark })
          }
        }
        if (name === 'turns-2ch.wav' || name === 'noisy-bed.wav') {
          const fedSec = (samples.length / RATE) * channels.length
          record({
            kind: 'worklet',
            fixture: name.replace(/\.wav$/, ''),
            repeat,
            worklet_ms_per_audio_s: fedSec === 0 ? null : cpuMs / fedSec
          })
        }
        const decoded = []
        for (const window of windows) {
          const result = await decode(window.audio)
          const embedMs = await embedOf(window.audio)
          decoded.push({ window, result, embedMs })
          if (!window.partial) parity.push({ channel: window.channel, partial: false, text: result.text })
        }
        const events = decoded.map((item, index) => ({
          index,
          arrivalMs: item.window.atMs,
          serviceMs: item.result.pathMs + warmVocab + item.embedMs
        }))
        const waited = queueWaits(events) ?? []
        let firstPartial: number | null = null
        let firstAt = Number.POSITIVE_INFINITY
        for (let index = 0; index < decoded.length; index++) {
          const item = decoded[index]!
          const queueWaitMs = waited[index]?.queueWaitMs
          const row = {
            kind: 'window',
            fixture: name.replace(/\.wav$/, ''),
            repeat,
            channel: item.window.channel,
            partial_or_final: item.window.partial ? 'partial' : 'final',
            emit_ms: item.window.atMs - item.window.onsetMs,
            queue_wait_ms: queueWaitMs,
            vocab_ms: warmVocab,
            decode_ms: item.result.decodeMs,
            retry_decodes: item.result.retries,
            pad_share: item.result.padShare,
            text_nonempty: item.result.text.length > 0,
            ...(SPEAKER ? { speaker_embed_ms: item.embedMs } : {})
          }
          record(row)
          const visibleDecode = item.result.pathMs
          if (item.window.partial && item.result.text.length > 0 && item.window.atMs < firstAt) {
            const candidate = firstPartialMs({
              emitMs: row.emit_ms,
              queueWaitMs,
              vocabMs: warmVocab,
              decodeMs: visibleDecode,
              embedMs: item.embedMs
            })
            if (candidate !== null) {
              firstAt = item.window.atMs
              firstPartial = candidate
            }
          }
          if (!item.window.partial && item.window.atMs >= item.window.offsetMs) {
            const finalLatency = finalLatencyMs({
              afterOffsetMs: Math.max(0, item.window.atMs - item.window.offsetMs),
              queueWaitMs,
              vocabMs: warmVocab,
              decodeMs: visibleDecode,
              embedMs: item.embedMs
            })
            record({
              kind: 'derived',
              fixture: name.replace(/\.wav$/, ''),
              repeat,
              final_latency_ms: finalLatency
            })
          }
        }
        record({
          kind: 'derived',
          fixture: name.replace(/\.wav$/, ''),
          repeat,
          first_partial_ms: firstPartial
        })
        writeFileSync(
          join(dirname(outPath), `parity-${name.replace(/\.wav$/, '')}.json`),
          `${JSON.stringify({ fixture: name, speechSource: manifest.speechSource, finals: parity })}\n`
        )
        console.log(`${name} repeat ${repeat} windows ${windows.length} first ${firstPartial ?? 'UNKNOWN'}`)
      }
    }

    for (const row of measureSteadyBed(REPEATS)) record(row)
    await measureDictation(port, files, fixtureDir, manifest.files, record, dirname(outPath))
    await measureTranslation(record)
    expect(readFileSync(outPath, 'utf8').length).toBeGreaterThan(20)
  }, 45 * 60 * 1000)
})

async function measureDictation(
  shared: HostPort,
  files: ReturnType<typeof modelFiles>,
  fixtureDir: string,
  manifestFiles: Array<{ name: string }>,
  record: (row: Record<string, unknown>) => void,
  outDir: string
): Promise<void> {
  requireDictationFixtures(manifestFiles.map((file) => file.name))
  const samplesByClip = new Map<string, Float32Array>()
  for (const name of DICTATION_CLIP_NAMES) {
    samplesByClip.set(name, readWavPcm16(join(fixtureDir, name)).samples)
  }
  for (const cell of dictationMeasurePlan(REPEATS)) {
    const samples = samplesByClip.get(cell.clip)
    if (!samples) throw new Error(`missing fixture ${cell.clip}`)
    const port = cell.thermal === 'warm' ? shared : new HostPort()
    if (cell.thermal === 'cold') attachParakeetHost(port, { loadSherpa })
    const run = makeDictation(port, files, samples, cell.thermal === 'warm')
    const prime = cell.thermal === 'warm' && cell.repeat === 1 && !cell.concurrent
    if (prime) await run(0, false)
    stats.capture = !cell.concurrent
    const holdMs = (samples.length / RATE) * 1000
    const timing = await run(holdMs, true, cell.concurrent)
    const clipId = cell.clip.replace(/\.wav$/, '')
    record({
      kind: 'dictation',
      clip: clipId,
      thermal: cell.thermal,
      concurrent_live: cell.concurrent,
      repeat: cell.repeat,
      release_to_text_ms: timing.releaseMs,
      key_down_to_text_ms: timing.downMs,
      release_to_text_cpu_ms: timing.cpuMs,
      host_cpu_ms: timing.hostCpuMs
    })
    if (timing.live) await timing.live
    const queued = cell.concurrent ? 'queued' : 'alone'
    const parity = { fixture: cell.clip, thermal: cell.thermal, concurrent: cell.concurrent, text: timing.text }
    writeFileSync(join(outDir, `parity-${clipId}-${cell.thermal}-${queued}.json`), `${JSON.stringify(parity)}\n`)
    const release = Math.round(timing.releaseMs)
    console.log(`${cell.clip} ${cell.thermal} concurrent ${cell.concurrent} release ${release}`)
    if (cell.thermal === 'cold') (globalThis as { gc?: () => void }).gc?.()
  }
}

async function measureTranslation(record: (row: Record<string, unknown>) => void): Promise<void> {
  for (const linesPerMin of [10, 25]) {
    for (let repeat = 1; repeat <= REPEATS; repeat++) {
      const waits = await translationWaits(linesPerMin)
      for (const translation_queue_wait_ms of waits) {
        record({ kind: 'translation', lines_per_min: linesPerMin, repeat, translation_queue_wait_ms })
      }
      console.log(`translation ${linesPerMin}/min repeat ${repeat} n ${waits.length}`)
    }
  }
}
