/**
 * The TinyASR engine as the main process sees it: which files a language needs, whether they are on this computer, and
 * a transcription request to the speech utility process. Downloads go through the speech model library.
 */
import { access, rm, stat, writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { app } from 'electron'
import {
  TINYASR_BASE_URL,
  TINYASR_COMPONENT_FAILURE,
  TINYASR_DETECTOR,
  TINYASR_FILE_FAILURE,
  TINYASR_PACKS,
  TINYASR_VOICE_DETECTOR,
  tinyAsrCandidates,
  tinyAsrFilesFor,
  type TinyAsrModelFiles
} from '../shared/tinyasr-packs'
import { parakeetRelease, parakeetReleaseIfIdle, tinyAsrHostTranscribe } from './parakeet'
import { tinyAsrAddonPaths, type TinyAsrSpeech } from './tiny-asr-host-engine'

export const TINYASR_MODEL_ID = 'tinyasr-v1'
export const tinyAsrRoot = (): string => join(app.getPath('userData'), 'tinyasr')
const userRemovedMarker = (): string => join(tinyAsrRoot(), '.user-removed')

function systemLanguage(): string {
  try {
    return app.getLocale?.() ?? ''
  } catch {
    return ''
  }
}

/**
 * What the model library downloads for the chosen meeting language. A language TinyASR does not know has no files of
 * its own, so the card keeps the ones of the automatic choice.
 */
export function tinyAsrModelTier(language: string) {
  const system = systemLanguage()
  const files = tinyAsrFilesFor(language, system)
  return {
    root: tinyAsrRoot(),
    baseUrl: TINYASR_BASE_URL,
    files: files.length > 0 ? files : tinyAsrFilesFor('auto', system)
  }
}

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false
  )

// A component or file that did not load stays so until the app ends or the model is removed.
let loadFailed = false
let loadFailureListener: () => void = () => {}

/** Called once when the speech process could not load TinyASR. */
export function onTinyAsrLoadFailure(listener: () => void): void {
  loadFailureListener = listener
}

/**
 * False where this build or this computer has no TinyASR component, or it did not load: meetings then run on
 * Whisper.
 */
export async function tinyAsrUsable(): Promise<boolean> {
  if (loadFailed) return false
  for (const path of tinyAsrAddonPaths()) if (await exists(path)) return true
  return false
}

/** The component is usable and TinyASR knows the language. */
export async function tinyAsrCanRun(language: string): Promise<boolean> {
  return tinyAsrCandidates(language, systemLanguage()).length > 0 && (await tinyAsrUsable())
}

export const tinyAsrUserRemoved = (): Promise<boolean> => exists(userRemovedMarker())

export async function removeTinyAsrModels(): Promise<void> {
  await parakeetRelease().catch(() => undefined)
  // A fresh download may well load.
  loadFailed = false
  await rm(join(tinyAsrRoot(), TINYASR_MODEL_ID), { recursive: true, force: true })
  await mkdir(tinyAsrRoot(), { recursive: true })
  await writeFile(userRemovedMarker(), '1\n', 'utf8')
}

interface InstalledTinyAsr {
  files: TinyAsrModelFiles
  speech: Pick<TinyAsrSpeech, 'candidates' | 'fallback'>
}

/** What decodes this language from the files on disk. Null when something it needs is not here. */
export async function installedTinyAsr(language: string): Promise<InstalledTinyAsr | null> {
  if (!(await tinyAsrCanRun(language))) return null
  const system = systemLanguage()
  const needed = tinyAsrFilesFor(language, system)
  const dir = join(tinyAsrRoot(), TINYASR_MODEL_ID)
  for (const file of needed) {
    const found = await stat(join(dir, file.filename)).catch(() => null)
    if (found?.size !== file.bytes) return null
  }
  const candidates = tinyAsrCandidates(language, system)
  // The computer's language leads until the detector has answered, when it is one of the candidates.
  const own = tinyAsrCandidates(system.split(/[-_]/)[0] || 'en', system)[0]
  return {
    files: {
      kind: 'tinyasr',
      packs: TINYASR_PACKS.filter((pack) => needed.includes(pack)).map((pack) => ({
        path: join(dir, pack.filename),
        languages: pack.languages
      })),
      detector: needed.includes(TINYASR_DETECTOR) ? join(dir, TINYASR_DETECTOR.filename) : null,
      voiceDetector: join(dir, TINYASR_VOICE_DETECTOR.filename)
    },
    speech: { candidates, fallback: candidates.includes(own) ? own : candidates.includes('en') ? 'en' : candidates[0] }
  }
}

export interface TinyAsrOptions {
  /** A Settings language name, a code, or 'auto'. */
  language?: string
  vocabulary?: readonly string[]
  priority?: 'dictation' | 'live'
  /** Which side of the call: each keeps its own last detected language. */
  side?: string
  partial?: boolean
}

/** One mono 16kHz window. Throws when TinyASR cannot run it: an empty text always means silence. */
export async function tinyAsrTranscribe(samples: Float32Array, options: TinyAsrOptions = {}): Promise<string> {
  const installed = await installedTinyAsr(options.language || 'auto')
  if (!installed) throw new Error('No installed speech model can decode this window.')
  return tinyAsrHostTranscribe(
    samples,
    installed.files,
    { ...installed.speech, side: options.side ?? 'you', partial: options.partial === true },
    { vocabulary: options.vocabulary, priority: options.priority }
  ).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : ''
    if (!loadFailed && (message === TINYASR_COMPONENT_FAILURE || message === TINYASR_FILE_FAILURE)) {
      loadFailed = true
      loadFailureListener()
    }
    throw error
  })
}

/** Loads the files once, so that a component or file that cannot be loaded is known before anyone speaks. */
export async function checkTinyAsrLoads(language: string): Promise<void> {
  await tinyAsrTranscribe(new Float32Array(0), { language }).catch(() => undefined)
  await parakeetReleaseIfIdle().catch(() => undefined)
}
