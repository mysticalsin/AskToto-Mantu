import type { ListenAudioChannel } from './listen-audio-channels'
import { BEHIND_MSG, FULL_MSG, MODEL_FALLBACK_NOTE } from './listen-admitted-queue'
import { isWindows } from './keys'
import {
  CLOUD_LANGUAGE_NEXT_START_MSG,
  cloudTrackLostMessage,
  cloudTrackReconnectingMessage,
  DROPPED_MSG,
  LOADING_DROPPED_MSG,
  MEETING_AUDIO_OFF_NOTE,
  MIC_LOST_MSG,
  MIC_RECOVERY_FAILED_MSG,
  MIC_UNAVAILABLE_NOTE,
  OFFLINE_MSG,
  ON_DEVICE_FALLBACK_NOTE,
  RECONNECTING_MSG,
  RUNTIME_FALLBACK_NOTE,
  THEM_LOST_MSG,
  THEM_SILENT_MSG
} from './listen-notes'
import { PARAKEET_STALLED_MSG } from './listen-parakeet-window'

export type StopDrainOutcome = 'drained' | 'aborted' | 'revoked'
export type StopDrainCallback = (outcome: StopDrainOutcome) => void

export function settleStopCallbacks(operation: { callbacks: StopDrainCallback[] }, outcome: StopDrainOutcome): void {
  const callbacks = operation.callbacks.splice(0)
  for (const callback of callbacks) {
    try {
      callback(outcome)
    } catch (error) {
      console.warn('[listen] stop drain callback failed:', error)
    }
  }
}

export const STOP_FLUSH_INCOMPLETE_MSG =
  'Could not confirm the final audio flush. The transcript may be missing the last words.'
export const STOP_DRAIN_INCOMPLETE_MSG =
  'Transcription did not finish before Stop completed. The transcript may be incomplete.'
export const CLOUD_STT_FINALIZE_INCOMPLETE_MSG =
  'Cloud speech did not confirm its final words before Stop completed. The transcript may be incomplete.'

// Stop-only bounds on time without progress, not on total time. Each is above the engine's worst single window
// (timeout times attempts), so a slow decoder that is still working never loses its backlog.
const WHISPER_STOP_DRAIN_NO_PROGRESS_MS = 180_000
const NATIVE_STOP_DRAIN_NO_PROGRESS_MS: Record<string, number> = {
  parakeet: 2 * 5_000 + 1_000,
  apple: 5_000 + 1_000,
  cohere: 15_000 + 1_000,
  tinyasr: 15_000 + 1_000
}

export function stopDrainNoProgressMs(engine: string): number {
  return NATIVE_STOP_DRAIN_NO_PROGRESS_MS[engine] ?? WHISPER_STOP_DRAIN_NO_PROGRESS_MS
}

/** How much captured speech never became text, or null when it is too little to matter. */
export function missingSpeechMessage(samples: number): string | null {
  if (samples < 8_000) return null
  const seconds = Math.max(1, Math.round(samples / 16_000))
  return `About ${seconds} second${seconds === 1 ? '' : 's'} of speech could not be transcribed.`
}

export const FINISHING_MSG =
  'Finishing the transcript. Keep Métis open until this is done, and your meeting will be saved.'
export const MODEL_FAILED_STOP_MSG =
  'The speech model could not load. Check your internet connection and free disk space, then start Listen again.'

/** The banner after Stop: what was already shown, plus a line for each part of the stop that did not finish. */
export function stopBannerError(
  shown: string | null,
  operation: { flushIncomplete: boolean; drainIncomplete: boolean; missingSamples?: number; modelFailed?: boolean },
  finalizeIncomplete: boolean
): string | null {
  const warnings = [
    operation.flushIncomplete ? STOP_FLUSH_INCOMPLETE_MSG : null,
    operation.drainIncomplete ? STOP_DRAIN_INCOMPLETE_MSG : null,
    finalizeIncomplete ? CLOUD_STT_FINALIZE_INCOMPLETE_MSG : null,
    operation.modelFailed ? MODEL_FAILED_STOP_MSG : null,
    missingSpeechMessage(operation.missingSamples ?? 0)
  ].filter((warning): warning is string => warning !== null)
  let error = shown
  for (const warning of warnings) {
    if (!error) error = warning
    else if (!error.includes(warning)) error = `${error} ${warning}`
  }
  return error
}

/**
 * Why a Stop differs from an ordinary one. 'discard': the meeting is thrown away, so nobody waits for its words.
 * 'objected': a participant may have objected, so the words are finished but no save is promised.
 */
export type StopEnd = 'discard' | 'objected'

export interface StopDrainOperation {
  epoch: number
  requestId: string
  phase: 'sealing' | 'draining' | 'finalizing' | 'finished'
  pendingAcks: Map<'them' | 'you', ListenAudioChannel>
  callbacks: StopDrainCallback[]
  ackTimer: ReturnType<typeof setTimeout> | null
  flushIncomplete: boolean
  drainIncomplete: boolean
  /** A new Start asked to stop waiting for the model, or the meeting is thrown away. */
  giveUp?: boolean
  end?: StopEnd
  missingSamples?: number
  modelFailed?: boolean
  beginDrain: () => void
}

// Notes that say how Listen is running, not why a meeting has no words.
export const NOT_A_PROBLEM: ReadonlySet<string> = new Set([
  BEHIND_MSG,
  FULL_MSG,
  FINISHING_MSG,
  MODEL_FALLBACK_NOTE,
  ON_DEVICE_FALLBACK_NOTE,
  RUNTIME_FALLBACK_NOTE,
  CLOUD_LANGUAGE_NEXT_START_MSG
])

export const MIC_WAS_UNAVAILABLE =
  'Nothing was transcribed because the microphone could not be opened. Check that a microphone is connected, free and allowed for Métis, then start Listen again.'
const MIC_WAS_LOST =
  'Nothing was transcribed because microphone input stopped. Check your microphone, then start Listen again.'
const NOT_HEARD = `Nothing was heard. Check the call volume and that ${
  isWindows ? 'the meeting plays through your default output device' : 'Screen Recording is on'
}, then start Listen again.`
const NOT_LOADED =
  'Nothing was transcribed because the speech model had not loaded. Check your internet connection, then start Listen again.'
const cloudDropped = (side: 'you' | 'them'): [string, string][] => {
  const past = `Nothing was transcribed. Cloud transcription for ${side === 'you' ? 'your microphone' : 'the other side'} dropped. Check your internet connection, then start Listen again.`
  return [
    [cloudTrackReconnectingMessage(side), past],
    [cloudTrackLostMessage(side), past]
  ]
}
// The last meeting's loss report, shown while this one ran: it is not about this one.
const LAST_MEETING_LOSS = /^Last meeting: About \d+ seconds? of speech could not be transcribed\./

// A note about a capture that is running is written for that moment. After Stop it is said as what happened.
const AFTER_STOP = new Map([
  [THEM_SILENT_MSG, NOT_HEARD],
  [THEM_LOST_MSG, NOT_HEARD],
  [
    MEETING_AUDIO_OFF_NOTE,
    'Nothing was heard. Meeting audio was off, so only your microphone was used. Check that Screen Recording is on for Métis, then start Listen again.'
  ],
  [MIC_UNAVAILABLE_NOTE, MIC_WAS_UNAVAILABLE],
  [MIC_LOST_MSG, MIC_WAS_LOST],
  [MIC_RECOVERY_FAILED_MSG, MIC_WAS_LOST],
  [OFFLINE_MSG, NOT_LOADED],
  [RECONNECTING_MSG, NOT_LOADED],
  ...cloudDropped('you'),
  ...cloudDropped('them'),
  [LOADING_DROPPED_MSG, 'Nothing was transcribed because the speech model was still loading. Start Listen again.'],
  [DROPPED_MSG, 'Nothing was transcribed because transcription fell behind. Start Listen again.'],
  [PARAKEET_STALLED_MSG, 'Nothing was transcribed because speech recognition failed on the audio. Start Listen again.']
])

// Listen's own reason, mirrored for Review, which is not handed Listen's state.
let speechProblem: string | null = null
const speechProblemListeners = new Set<() => void>()

export function publishSpeechProblem(error: string | null, modelFailed: boolean): void {
  // A stop warning can follow the live note in the same text: the warning is then the reason.
  const [live, past] = [...AFTER_STOP].find(([note]) => error?.startsWith(note)) ?? ['', null]
  const rest = error?.slice(live.length).replace(LAST_MEETING_LOSS, '').trim()
  const shown = rest && !NOT_A_PROBLEM.has(rest) ? rest : null
  const next = shown ?? (modelFailed ? MODEL_FAILED_STOP_MSG : past)
  if (next === speechProblem) return
  speechProblem = next
  for (const listener of speechProblemListeners) listener()
}

export function subscribeSpeechProblem(listener: () => void): () => void {
  speechProblemListeners.add(listener)
  return () => void speechProblemListeners.delete(listener)
}

export const readSpeechProblem = (): string | null => speechProblem

// A Start that was waiting on this Stop replaces its banner at once, so the loss report travels with it.
const CARRY_MS = 5_000
export const CARRIED_PREFIX = 'Last meeting: '
let carried: { note: string; at: number } | null = null

export function carryMissingNotice(missing: string | null): void {
  carried = missing ? { note: `${CARRIED_PREFIX}${missing}`, at: Date.now() } : null
}

export function takeCarriedNotice(): string | null {
  const note = carried && Date.now() - carried.at < CARRY_MS ? carried.note : null
  carried = null
  return note
}
