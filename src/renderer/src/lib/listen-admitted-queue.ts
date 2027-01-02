import { dropSupersededPartials, nextJob } from './listen-queue-policy'

/**
 * Admitted speech windows that do not fit the live decode cap.
 *
 * The live queue stays capped. Windows that already passed the speech gate wait here as the same
 * object the capture path handed us (no second copy of the PCM) and drain in capture order.
 * Silence and empty buffers are not admitted: the live trim may still drop those.
 */

/** Same floor as the capture worklet: quieter than this never counted as speech. */
const ADMIT_RMS = 0.005

export interface AdmittedAudioWindow {
  audio: Float32Array
  speaker: string
  partial?: boolean
  startedAt?: number
}

export interface AdmissionMark {
  t: number
  speaker: string
}

interface AdmittedSlot {
  overflow: AdmittedAudioWindow[]
  newest: AdmissionMark | null
  epoch: number
  /** Speech samples in the window being decoded, and in windows whose decode failed. */
  inFlight: number
  lost: number
  /** Set when the cap first refuses speech, and 'told' once the person has been told. */
  refused?: 'new' | 'told'
}

const slots = new WeakMap<object, AdmittedSlot>()

/** Waiting speech past the live cap: 30 minutes of 16 kHz Float32, about 115 MB. The start is what is kept. */
export const MAX_PARKED_SPEECH_SAMPLES = 30 * 60 * 16_000

// Measured once per window: waiting audio reaches 30 minutes, too much to rescan after every decode.
const measured = new WeakMap<Float32Array, boolean>()

export function windowIsAdmitted(audio: Float32Array | null | undefined): boolean {
  if (!audio || audio.length === 0) return false
  const known = measured.get(audio)
  if (known !== undefined) return known
  let sum = 0
  for (let i = 0; i < audio.length; i += 1) {
    const sample = audio[i] ?? 0
    sum += sample * sample
  }
  const admitted = Math.sqrt(sum / audio.length) >= ADMIT_RMS
  measured.set(audio, admitted)
  return admitted
}

export function admittedSlot(queueRef: object): AdmittedSlot {
  let slot = slots.get(queueRef)
  if (!slot) {
    slot = { overflow: [], newest: null, epoch: -1, inFlight: 0, lost: 0 }
    slots.set(queueRef, slot)
  }
  return slot
}

/** A new capture epoch must not replay the previous meeting's parked windows. */
export function syncAdmittedEpoch(queueRef: object, epoch: number): AdmittedSlot {
  const slot = admittedSlot(queueRef)
  if (slot.epoch !== epoch) {
    slot.overflow.length = 0
    slot.newest = null
    slot.inFlight = 0
    slot.lost = 0
    slot.refused = undefined
    slot.epoch = epoch
    publishWaitingSpeech(0)
  }
  return slot
}

/** Read at quit time by main and by the in-app Quit: how much captured speech has no text yet. */
function publishWaitingSpeech(samples: number): void {
  const shared = globalThis as { window?: { __metisWaitingSpeechSeconds?: number; __metisQuitAccepted?: boolean } }
  if (!shared.window) return
  shared.window.__metisWaitingSpeechSeconds = Math.round(samples / 16_000)
  if (samples === 0) shared.window.__metisQuitAccepted = false
}

export function releaseAdmittedQueue(queueRef: object): void {
  publishWaitingSpeech(0)
  const slot = slots.get(queueRef)
  if (!slot) return
  slot.overflow.length = 0
  slot.newest = null
}

export function admittedOverflowCount(queueRef: object): number {
  return slots.get(queueRef)?.overflow.length ?? 0
}

export function noteAdmittedWindow(slot: AdmittedSlot, speaker: string, at: number, audio: Float32Array): void {
  if (!windowIsAdmitted(audio)) return
  slot.newest = { t: at, speaker }
}

export function admittedOverflow<T extends AdmittedAudioWindow>(queueRef: object): T[] {
  return admittedSlot(queueRef).overflow as T[]
}

/**
 * Once the live cap has spilled, later admitted windows stay on the overflow tail so they cannot
 * jump ahead of audio that is already waiting. Silence and below-gate audio that arrive after the
 * spill are dropped: they are not decoded, and they are not folded into a parked window. Coalesce
 * still folds an admitted window into whichever side receives it.
 */
export function offerParkedWindow<T extends { audio: Float32Array }>(
  live: T[],
  overflow: T[],
  job: T,
  coalesce: boolean,
  cap: number,
  offer: (queue: T[], job: T, coalesce: boolean) => void,
  slot?: { lost: number; refused?: 'new' | 'told' }
): void {
  if (overflow.length > 0 && !windowIsAdmitted(job.audio)) return
  const parked = overflow.reduce((sum, window) => sum + window.audio.length, 0)
  if (overflow.length > 0 && parked + job.audio.length > MAX_PARKED_SPEECH_SAMPLES) {
    // Refused, and counted: Stop says how much is missing.
    if (slot && (job as { partial?: boolean }).partial !== true) {
      slot.lost += job.audio.length
      slot.refused ??= 'new'
    }
    return
  }
  if (overflow.length > 0) offer(overflow, job, coalesce)
  else offer(live, job, coalesce)
  if (live.length + overflow.length > cap) pruneStalePreviews(live, overflow)
  relocateAdmittedOverflow(live, overflow, cap)
}

/**
 * Keep the oldest `cap` live windows. Admitted windows past that cap move to `overflow` as the same
 * objects. Non-admitted windows past the cap are dropped. A queue with no admitted window is left
 * untouched so the existing oldest-first trim still owns pure silence.
 */
export function relocateAdmittedOverflow<T extends { audio: Float32Array }>(
  live: T[],
  overflow: T[],
  cap: number
): void {
  if (!Number.isFinite(cap) || cap < 0 || live.length <= cap) return
  if (!live.some((window) => windowIsAdmitted(window.audio))) return
  const tail = live.splice(cap)
  for (const window of tail) {
    if (windowIsAdmitted(window.audio)) overflow.push(window)
  }
}

export function refillAdmittedLive<T>(live: T[], overflow: T[], cap: number): void {
  if (!Number.isFinite(cap) || cap <= 0) return
  while (live.length < cap && overflow.length > 0) {
    const next = overflow.shift()
    if (next) live.push(next)
  }
}

/** Cloud send has no local decode cap; the parked tail must be visible to the same in-order walk. */
export function drainAdmittedOverflow<T>(live: T[], overflow: T[]): void {
  while (overflow.length > 0) {
    const next = overflow.shift()
    if (next) live.push(next)
  }
}

export function waitingBeyondInFlight(queueRef: object, liveLength: number): boolean {
  return liveLength > 0 || admittedOverflowCount(queueRef) > 0
}

export interface PlaceholderLine {
  speaker: string
  text: string
  t: number
  provisional?: boolean
}

/** Point the single "…" line at the newest admitted window. Real provisional captions stay put. */
export function retargetAdmittedPlaceholder<T extends PlaceholderLine>(
  lines: readonly T[],
  mark: AdmissionMark
): { lines: T[]; changed: boolean } {
  const index = lines.findIndex((line) => line.provisional === true && line.text === '…')
  if (index >= 0 && lines[index]?.t === mark.t && lines[index]?.speaker === mark.speaker) {
    return { lines: lines as T[], changed: false }
  }
  const placeholder = { speaker: mark.speaker, text: '…', t: mark.t, provisional: true } as T
  if (index < 0) return { lines: [...lines, placeholder], changed: true }
  const next = lines.slice()
  next[index] = placeholder
  return { lines: next, changed: true }
}

export function publishAdmittedPlaceholder(
  linesRef: { current: PlaceholderLine[] } | null | undefined,
  setLines: ((lines: PlaceholderLine[]) => void) | null | undefined,
  provisionalRef: { current: AdmissionMark | null } | null | undefined,
  mark: AdmissionMark | null
): void {
  if (!linesRef || !setLines || !mark) return
  const current = linesRef.current ?? []
  const result = retargetAdmittedPlaceholder(current, mark)
  if (provisionalRef) provisionalRef.current = { t: mark.t, speaker: mark.speaker }
  if (!result.changed) return
  linesRef.current = result.lines
  setLines(result.lines)
}

type SpeechWindow = { audio: Float32Array; speaker: string; partial?: boolean }

/** Under backlog a superseded preview is decode time and memory spent on audio a later window already holds. */
function pruneStalePreviews<T>(live: T[], overflow: T[]): void {
  const kept = new Set<unknown>(dropSupersededPartials([...live, ...overflow] as unknown as SpeechWindow[]))
  for (const queue of [live, overflow]) queue.splice(0, queue.length, ...queue.filter((job) => kept.has(job)))
}

const speechSamples = (job: SpeechWindow): number =>
  job.partial !== true && windowIsAdmitted(job.audio) ? job.audio.length : 0

/** nextJob that remembers how much speech is in flight (read before a worker transfer detaches the buffer). */
export function takeWindow<T extends SpeechWindow>(queueRef: object, live: T[]): T | undefined {
  const job = nextJob(live)
  admittedSlot(queueRef).inFlight = job ? speechSamples(job) : 0
  return job
}

export function noteLostWindow(queueRef: object): void {
  const slot = admittedSlot(queueRef)
  slot.lost += slot.inFlight
  slot.inFlight = 0
}

function waitingSamples(queueRef: object, live: readonly SpeechWindow[]): number {
  const parked = admittedOverflow<SpeechWindow>(queueRef)
  return [...live, ...parked].reduce((sum, job) => sum + speechSamples(job), 0)
}

/** Speech that will not reach the transcript if the session ends now. */
export function missingSpeechSamples(queueRef: object, live: readonly SpeechWindow[], busy: boolean): number {
  const slot = admittedSlot(queueRef)
  return slot.lost + (busy ? slot.inFlight : 0) + waitingSamples(queueRef, live)
}

/** Said once at Start; any later problem may take its place. Kept here so this module stays dependency free. */
export const MODEL_FALLBACK_NOTE =
  'The selected speech model was not ready at Start, so this meeting uses on-device speech.'

export const BEHIND_MSG = 'Transcription is running behind. The text will catch up, nothing is being skipped.'
const BEHIND_AFTER_SAMPLES = 30 * 16_000
const CAUGHT_UP_SAMPLES = 6 * 16_000

export const FULL_MSG = 'Transcription is too far behind. New speech is no longer being kept.'

/** One notice while decoding is clearly behind real time, and a plainer one once new speech is being refused. */
export function noteBacklog<S extends { error: string | null }>(
  queueRef: { current: SpeechWindow[] },
  ready: boolean,
  setState: (next: (state: S) => S) => void,
  busy = false
): void {
  const slot = admittedSlot(queueRef)
  const waiting = waitingSamples(queueRef, queueRef.current)
  publishWaitingSpeech(waiting + (busy ? slot.inFlight : 0))
  if (slot.refused === 'new') {
    slot.refused = 'told'
    setState((s) => ({ ...s, error: FULL_MSG }))
  } else if (slot.refused === 'told' && waiting < MAX_PARKED_SPEECH_SAMPLES - 60 * 16_000) {
    slot.refused = undefined
    setState((s) => (s.error === FULL_MSG ? { ...s, error: null } : s))
  }
  if (ready && waiting > BEHIND_AFTER_SAMPLES)
    setState((s) => (s.error == null || s.error === MODEL_FALLBACK_NOTE ? { ...s, error: BEHIND_MSG } : s))
  else if (waiting < CAUGHT_UP_SAMPLES) setState((s) => (s.error === BEHIND_MSG ? { ...s, error: null } : s))
}
