/**
 * TinyASR inside the speech utility process: loads the native addon, unpacks the downloaded files, keeps the loaded
 * language files and picks the language of each window. parakeet-asr-host.ts drives it like a sherpa recognizer.
 * A failure is always an error: an empty text means silence to the page.
 */
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { cpus } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { gunzip } from 'node:zlib'
import { asrThreadsForCpu } from '../shared/device-budget'
import { TINYASR_COMPONENT_FAILURE, TINYASR_FILE_FAILURE, type TinyAsrModelFiles } from '../shared/tinyasr-packs'

const SAMPLE_RATE = 16_000

/** The numbers measured on 2026-12-30: one finished window at a time. Silence is added only for a last try. */
export const TINYASR_TUNING = {
  beam: 4,
  /** Beam 4 can return no words for fast speech; one more try with beam 1. */
  retryBeam: 1,
  /** A window that starts inside speech can give no words at any beam. Silence before it brings them back. */
  retryPadSeconds: 0.5,
  /** An interim window shorter than this keeps the last language of its side of the call. */
  detectMinSeconds: 1.8,
  /** What the addon accepts as context phrases; a longer list or term would fail every decode. */
  maxPhrases: 1000,
  maxPhraseBytes: 200
} as const

/** What the addon exports (native/tinyasr-core). Every buffer is an unpacked file; every failure rejects or throws. */
export interface TinyAsrWord {
  text: string
  start: number
  end: number
  /** No space before this word. */
  join?: boolean
}

export interface TinyAsrNativeModel {
  languages(): string[]
  transcribe(
    pcm: Float32Array,
    options: { language: string; beam: number; phrases?: string[]; phraseScore?: number }
  ): Promise<TinyAsrWord[]>
  dispose(): void
}

export interface TinyAsrNativeDetector {
  detect(pcm: Float32Array, candidates: string[]): Promise<{ language: string; probability: number } | null>
  dispose(): void
}

export interface TinyAsrNative {
  coreVersion(): string
  load(pack: Uint8Array, voiceDetector: Uint8Array, threads: number): Promise<TinyAsrNativeModel>
  loadDetector(detector: Uint8Array, voiceDetector: Uint8Array, threads: number): Promise<TinyAsrNativeDetector>
}

/** What the main process says about one window's language. */
export interface TinyAsrSpeech {
  candidates: readonly string[]
  /** Used until this side of the call has an answer from the detector. */
  fallback: string
  /** "you", "them" or "import": each keeps its own last language. */
  side: string
  partial: boolean
}

/** Where the addon file is looked for: the installed app's resources, then the development tree. */
export function tinyAsrAddonPaths(
  platform: string = process.platform,
  arch: string = process.arch,
  resourcesPath: string = process.resourcesPath || ''
): string[] {
  const name = `tinyasr-core.${platform}-${arch}.node`
  const here = dirname(fileURLToPath(import.meta.url))
  return [
    ...(resourcesPath ? [join(resourcesPath, 'tinyasr-core', name)] : []),
    // The project root is two levels up from src/main, three from the build's out/main/chunks.
    ...[join(here, '..', '..'), join(here, '..', '..', '..')].map((root) =>
      join(root, 'native', 'tinyasr-core', 'prebuilt', name)
    )
  ]
}

function loadTinyAsrNative(): TinyAsrNative {
  const requireNative = createRequire(import.meta.url)
  for (const path of tinyAsrAddonPaths()) {
    try {
      const loaded = requireNative(path) as TinyAsrNative
      if (typeof loaded?.load === 'function' && typeof loaded.loadDetector === 'function') return loaded
    } catch {
      // Try the next place. The path is not logged.
    }
  }
  throw new Error(TINYASR_COMPONENT_FAILURE)
}

const unzip = promisify(gunzip)

function withSilenceAround(samples: Float32Array): Float32Array {
  const pad = Math.round(SAMPLE_RATE * TINYASR_TUNING.retryPadSeconds)
  const padded = new Float32Array(samples.length + 2 * pad)
  padded.set(samples, pad)
  return padded
}

async function unpack(path: string): Promise<Uint8Array> {
  try {
    return await unzip(await readFile(path))
  } catch {
    // The path stays out of the message.
    throw new Error(TINYASR_FILE_FAILURE)
  }
}

function phrasesOf(vocabulary: readonly string[]): string[] {
  return vocabulary
    .filter((term) => Buffer.byteLength(term, 'utf8') <= TINYASR_TUNING.maxPhraseBytes)
    .slice(0, TINYASR_TUNING.maxPhrases)
}

const joinWords = (words: readonly TinyAsrWord[]): string =>
  words.reduce((text, word) => text + (text && !word.join ? ' ' : '') + word.text, '').trim()

interface TinyAsrStream {
  samples: Float32Array
  words: TinyAsrWord[]
  acceptWaveform(input: { samples: Float32Array }): void
}

export function createTinyAsrEngine(loadNative: () => TinyAsrNative = loadTinyAsrNative) {
  let native: TinyAsrNative | null = null
  const models = new Map<string, Promise<TinyAsrNativeModel>>()
  let detector: Promise<TinyAsrNativeDetector> | null = null
  const lastLanguage = new Map<string, string>()
  const addon = (): TinyAsrNative => (native ??= loadNative())
  const threads = (): number => asrThreadsForCpu(cpus().length)

  function model(path: string, voiceDetector: string): Promise<TinyAsrNativeModel> {
    let loading = models.get(path)
    if (!loading) {
      loading = (async () => addon().load(await unpack(path), await unpack(voiceDetector), threads()))()
      models.set(path, loading)
      // A failed load is tried again by the next window.
      loading.catch(() => models.delete(path))
    }
    return loading
  }

  function loadedDetector(path: string, voiceDetector: string): Promise<TinyAsrNativeDetector> {
    if (!detector) {
      detector = (async () => addon().loadDetector(await unpack(path), await unpack(voiceDetector), threads()))()
      detector.catch(() => (detector = null))
    }
    return detector
  }

  // The detector names a variant where a language has two ("ku-Sorani"); the files and candidates name the language.
  const base = (language: string): string => language.split('-')[0]

  function packFor(files: TinyAsrModelFiles, language: string): string {
    const pack = files.packs.find((candidate) => candidate.languages.includes(base(language)))
    if (!pack) throw new Error('No TinyASR model for this language.')
    return pack.path
  }

  async function languageOf(files: TinyAsrModelFiles, speech: TinyAsrSpeech, samples: Float32Array): Promise<string> {
    if (speech.candidates.length === 1) return speech.candidates[0]
    const known = lastLanguage.get(speech.side)
    const kept = known && speech.candidates.includes(base(known)) ? known : speech.fallback
    if (speech.partial && samples.length < SAMPLE_RATE * TINYASR_TUNING.detectMinSeconds) return kept
    if (!files.detector) throw new Error('The TinyASR language detector is missing.')
    const loaded = await loadedDetector(files.detector, files.voiceDetector)
    const found = await loaded.detect(samples, [...speech.candidates])
    if (!found || !speech.candidates.includes(base(found.language))) return kept
    lastLanguage.set(speech.side, found.language)
    return found.language
  }

  /** Loads every file a session with these languages can need. */
  async function warm(files: TinyAsrModelFiles, speech: TinyAsrSpeech): Promise<void> {
    const paths = new Set(speech.candidates.map((language) => packFor(files, language)))
    for (const path of paths) await model(path, files.voiceDetector)
    if (speech.candidates.length > 1 && files.detector) await loadedDetector(files.detector, files.voiceDetector)
  }

  /** A recognizer for one window: its language is chosen here, once, from the window as it was heard. */
  async function recognizer(
    files: TinyAsrModelFiles,
    speech: TinyAsrSpeech,
    samples: Float32Array,
    vocabulary: readonly string[]
  ) {
    const language = await languageOf(files, speech, samples)
    const loaded = await model(packFor(files, language), files.voiceDetector)
    const phrases = phrasesOf(vocabulary)
    const options = { language, ...(phrases.length > 0 ? { phrases } : {}) }
    return {
      createStream(): TinyAsrStream {
        const stream: TinyAsrStream = {
          samples: new Float32Array(0),
          words: [],
          acceptWaveform: (input) => {
            stream.samples = input.samples
          }
        }
        return stream
      },
      async decodeAsync(stream: TinyAsrStream): Promise<void> {
        stream.words = await loaded.transcribe(stream.samples, { ...options, beam: TINYASR_TUNING.beam })
        if (joinWords(stream.words) === '') {
          stream.words = await loaded.transcribe(stream.samples, { ...options, beam: TINYASR_TUNING.retryBeam })
        }
        if (joinWords(stream.words) === '') {
          const padded = withSilenceAround(stream.samples)
          stream.words = await loaded.transcribe(padded, { ...options, beam: TINYASR_TUNING.beam })
        }
      },
      getResult: (stream: TinyAsrStream): { text: string } => ({ text: joinWords(stream.words) })
    }
  }

  return { warm, recognizer }
}
