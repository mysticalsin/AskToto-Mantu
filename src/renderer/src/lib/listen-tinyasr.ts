/**
 * Live Listen bridge for TinyASR (main-process speech helper). Its own start and dispatch, beside
 * listen-cohere-sherpa.ts, so the decode pump stays small. The files are those of its model card in Settings.
 */
import { liveEngineForLanguage } from '@shared/parakeet-languages'
import type { SpeechModelAction, SpeechModelCard, SpeechModelsReply } from '@shared/speech-model-cards'
import type { SpeechModelId } from '@shared/speech-model-table'
import { tinyAsrCandidates, tinyAsrFilesFor } from '@shared/tinyasr-packs'
import { formatWhisperTierSize } from '@shared/whisper-device-tier'
import { dispatchSherpaFileWindow, type SherpaFileFeed, type SherpaFileWindow } from './listen-cohere-sherpa'
import { recognizerStatusFor, type RecognizerStatus } from './listen-recognizer-status'

const MODEL_ID: SpeechModelId = 'tinyasr-v1'
const CARD_POLL_MS = 500
const NOT_AVAILABLE = 'TinyASR is not available for this install.'
const NOT_DOWNLOADED = 'Could not download TinyASR.'

interface TinyAsrTotoBridge {
  tinyAsrFeed?: SherpaFileFeed
  speechModels?: (request?: { action: SpeechModelAction; id?: SpeechModelId }) => Promise<SpeechModelsReply>
}

function getTinyAsrBridge(): TinyAsrTotoBridge | undefined {
  return (globalThis as unknown as { window?: { toto?: TinyAsrTotoBridge } }).window?.toto
}

const systemLanguage = (): string => (typeof navigator === 'undefined' ? '' : navigator.language)

/** False for a chosen language TinyASR does not know: Whisper does those meetings. */
export function tinyAsrCovers(language: string): boolean {
  return tinyAsrCandidates(language, systemLanguage()).length > 0
}

/** The engine a meeting in this language runs, for the selected one. */
export function liveSpeechEngine<E extends string>(engine: E, language: string): E | 'whisper' {
  return engine === 'tinyasr' && !tinyAsrCovers(language) ? 'whisper' : liveEngineForLanguage(engine, language)
}

const FALLBACK_NAMES: Readonly<Record<string, string>> = {
  apple: 'Apple Speech',
  cohere: 'Cohere Transcribe 2',
  tinyasr: 'TinyASR'
}

/** Why a meeting left its on-device engine for Whisper, as Settings records it. */
export function fallbackReason(engine: string, language: string): string {
  if (engine === 'tinyasr' && !tinyAsrCovers(language)) return 'TinyASR does not know this language'
  return `${FALLBACK_NAMES[engine] ?? 'Parakeet'} failed repeatedly`
}

/** What TinyASR downloads for this language, or null when it does not know the language. */
export function tinyAsrDownloadSize(language: string): string | null {
  const files = tinyAsrFilesFor(language, systemLanguage())
  return files.length > 0 ? formatWhisperTierSize(files.reduce((sum, file) => sum + file.bytes, 0)) : null
}

export const tinyAsrCardOf = (cards: readonly SpeechModelCard[] | undefined): SpeechModelCard | undefined =>
  cards?.find((card) => card.id === MODEL_ID)

/** Whether the card says the model's files are on this computer. */
export function tinyAsrOnDisk(card: Pick<SpeechModelCard, 'state'> | undefined): boolean {
  return !!card && ['ready', 'in-use', 'selected', 'included'].includes(card.state)
}

export async function readTinyAsrCard(): Promise<SpeechModelCard | undefined> {
  return tinyAsrCardOf((await getTinyAsrBridge()?.speechModels?.())?.cards)
}

export function hasTinyAsrFeed(): boolean {
  return typeof getTinyAsrBridge()?.tinyAsrFeed === 'function'
}

export function hasTinyAsrBoot(): boolean {
  return hasTinyAsrFeed() && typeof getTinyAsrBridge()?.speechModels === 'function'
}

/** Downloads the model when it is missing. Returns its card, or undefined when the meeting ended meanwhile. */
async function fetchTinyAsr(
  isOpen: () => boolean,
  onLoading: (pct: number | null) => void
): Promise<SpeechModelCard | undefined> {
  const ask = getTinyAsrBridge()!.speechModels!
  let card = tinyAsrCardOf((await ask()).cards)
  if (isOpen() && (card?.state === 'not-downloaded' || card?.state === 'failed')) {
    card = tinyAsrCardOf((await ask({ action: 'download', id: MODEL_ID })).cards)
  }
  while (isOpen() && card?.state === 'downloading') {
    onLoading(Math.round(card.progress * 100))
    await new Promise((resolve) => setTimeout(resolve, CARD_POLL_MS))
    card = tinyAsrCardOf((await ask()).cards)
  }
  return isOpen() ? card : undefined
}

/**
 * An empty preview window asks main to load the model and decodes nothing. A refusal here (no native part, a
 * damaged file) is reported at once, so no speech is spent finding out.
 */
async function warmTinyAsr(language: string, isOpen: () => boolean): Promise<void> {
  const load = getTinyAsrBridge()!.tinyAsrFeed!(new Float32Array(0), 'you', undefined, true, language)
  let poll: ReturnType<typeof setInterval> | undefined
  const closed = new Promise<void>((resolve) => {
    poll = setInterval(() => !isOpen() && resolve(), CARD_POLL_MS)
  })
  try {
    await Promise.race([load, closed])
  } finally {
    clearInterval(poll)
  }
}

export async function bootTinyAsrSession(opts: {
  language: string
  isOpen: () => boolean
  setReadyNow: (ready: boolean) => void
  onLoading: (pct: number | null) => void
  onReady: (status: RecognizerStatus) => void
  onFail: (message: string) => void
  pump: () => void
}): Promise<void> {
  opts.setReadyNow(false)
  opts.onLoading(null)
  if (!hasTinyAsrBoot()) return opts.onFail(NOT_AVAILABLE)
  if (!tinyAsrCovers(opts.language)) return opts.onFail('TinyASR does not know the meeting language.')
  try {
    const card = await fetchTinyAsr(opts.isOpen, opts.onLoading)
    if (!opts.isOpen()) return
    if (!tinyAsrOnDisk(card)) return opts.onFail(card?.error ?? NOT_DOWNLOADED)
    // Load it into memory now: the status stays "loading" and the words spoken are queued.
    opts.onLoading(null)
    await warmTinyAsr(opts.language, opts.isOpen)
  } catch (error) {
    if (opts.isOpen()) opts.onFail(error instanceof Error && error.message ? error.message : NOT_AVAILABLE)
    return
  }
  if (!opts.isOpen()) return
  opts.setReadyNow(true)
  opts.onReady(recognizerStatusFor('tinyasr', null, opts.language, null))
  opts.pump()
}

export function dispatchTinyAsrWindow(opts: SherpaFileWindow): void {
  dispatchSherpaFileWindow(opts, getTinyAsrBridge()?.tinyAsrFeed, 'tinyasr')
}
