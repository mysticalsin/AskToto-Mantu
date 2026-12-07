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
}

const slots = new WeakMap<object, AdmittedSlot>()

export function windowIsAdmitted(audio: Float32Array | null | undefined): boolean {
  if (!audio || audio.length === 0) return false
  let sum = 0
  for (let i = 0; i < audio.length; i += 1) {
    const sample = audio[i] ?? 0
    sum += sample * sample
  }
  return Math.sqrt(sum / audio.length) >= ADMIT_RMS
}

export function admittedSlot(queueRef: object): AdmittedSlot {
  let slot = slots.get(queueRef)
  if (!slot) {
    slot = { overflow: [], newest: null, epoch: -1 }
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
    slot.epoch = epoch
  }
  return slot
}

export function releaseAdmittedQueue(queueRef: object): void {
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
  offer: (queue: T[], job: T, coalesce: boolean) => void
): void {
  if (overflow.length > 0 && !windowIsAdmitted(job.audio)) return
  if (overflow.length > 0) offer(overflow, job, coalesce)
  else offer(live, job, coalesce)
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
