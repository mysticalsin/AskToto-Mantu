import type { CaptureDegraded, CaptureHealth } from './listen-capture-state'

const FORBIDDEN = new RegExp(
  [
    '(?:\\b|\\d)(?:hz|khz)\\b',
    '(?:\\b|\\d)channels?\\b',
    '\\bpreflight\\b',
    '\\bengine\\b',
    '\\bwhisper\\b',
    '\\bparakeet\\b',
    'apple-speech',
    'cloud-stt',
    'system-default',
    'requested-device',
    'fallback-default',
    '[<>]'
  ].join('|'),
  'i'
)

export interface HeardLiveChipInput {
  paused: boolean
  captureDegraded?: Pick<CaptureDegraded, 'side' | 'note'> | null
  /** Outcome only. Sample rate and channel count are not inputs to this sentence. */
  selectionOutcome?: CaptureHealth['selectionOutcome'] | null
  noSpeechWarning?: boolean
}

/**
 * Status for the Heard live chip. A plain capture note stays whole.
 * With no note, the hover is one sentence. Sample rate, channel count,
 * engine name and preflight wording are not shown here.
 */
export function heardLiveChipTitle(input: HeardLiveChipInput): string | undefined {
  if (input.paused) return undefined
  const noted = cleanNote(input.captureDegraded?.note)
  if (noted) return noted
  const side = input.captureDegraded?.side
  const outcome = input.selectionOutcome
  if (side === 'you' || outcome === 'unavailable') return 'No microphone is available.'
  if (side === 'them') return 'Listening to the microphone only.'
  if (input.noSpeechWarning) return 'No speech detected yet.'
  if (outcome === 'fallback-default') return 'Using the default microphone.'
  return 'Hearing this meeting.'
}

function cleanNote(note: string | null | undefined): string | undefined {
  if (typeof note !== 'string') return undefined
  const trimmed = note.replace(/\s+/g, ' ').trim()
  if (trimmed.length < 2 || FORBIDDEN.test(trimmed)) return undefined
  if (!/\p{L}/u.test(trimmed)) return undefined
  return trimmed
}
