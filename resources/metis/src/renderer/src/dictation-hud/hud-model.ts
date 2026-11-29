/**
 * The dictation HUD's pure logic: the short pre-roll the page keeps while the microphone is warm, the level meter's
 * bars, the words for each state and what a failed getUserMedia means. No DOM, so it is unit-tested.
 */
import {
  HUD_ARM_AUDIO_MS,
  HUD_PRE_ROLL_MS,
  HUD_SAMPLE_RATE,
  type DictationHudView,
  type HudFailureReason,
  type HudViewState
} from '@shared/dictation-hud'

/**
 * The newest frames, bounded by duration. While the microphone is only warm, frames older than `maxAgeMs` are
 * history. While the dictation key is down, speech from that key-down is kept up to `capMs`, because the focused
 * field can take longer than the warm pre-roll to bind.
 */
export class PreRollRing {
  readonly #frames: Array<{ at: number; samples: Float32Array }> = []
  #samples = 0
  /** When the key went down. A renew does not move it. Null while nobody is holding the key. */
  #armAt: number | null = null
  readonly #maxSamples: number
  readonly #capMs: number

  constructor(
    private readonly maxAgeMs = HUD_PRE_ROLL_MS,
    sampleRate = HUD_SAMPLE_RATE,
    capMs = HUD_ARM_AUDIO_MS
  ) {
    this.#maxSamples = Math.ceil((maxAgeMs / 1000) * sampleRate)
    this.#capMs = capMs
  }

  /** Remember this key-down. Calling it again while the key is still down does not move the start. */
  arm(at: number): void {
    if (this.#armAt === null) this.#armAt = at
  }

  disarm(): void {
    this.#armAt = null
  }

  push(samples: Float32Array, now: number): void {
    this.#frames.push({ at: now, samples })
    this.#samples += samples.length
    if (this.#armAt === null) {
      while (this.#frames.length > 1 && this.#samples - (this.#frames[0]?.samples.length ?? 0) >= this.#maxSamples) {
        this.#samples -= this.#frames.shift()?.samples.length ?? 0
      }
      return
    }
    const oldest = Math.max(this.#armAt - this.maxAgeMs, now - this.#capMs)
    while (this.#frames.length > 1 && (this.#frames[0]?.at ?? Infinity) < oldest) {
      this.#samples -= this.#frames.shift()?.samples.length ?? 0
    }
  }

  /** The frames still inside the window at `now`, oldest first. The ring is emptied. */
  drain(now: number): Float32Array[] {
    const oldest =
      this.#armAt === null ? now - this.maxAgeMs * 2 : Math.max(this.#armAt - this.maxAgeMs, now - this.#capMs)
    const fresh = this.#frames.filter((frame) => frame.at >= oldest).map((frame) => frame.samples)
    this.clear()
    return fresh
  }

  clear(): void {
    this.#frames.length = 0
    this.#samples = 0
  }

  get size(): number {
    return this.#frames.length
  }
}

export const METER_BARS = 7

/** Bar heights (0.15..1) from a rolling level history, newest on the right, so the meter reads as a waveform. */
export function meterBars(history: readonly number[], bars = METER_BARS): number[] {
  const out: number[] = []
  for (let i = 0; i < bars; i++) {
    const level = history[history.length - bars + i] ?? 0
    out.push(Math.round((0.15 + 0.85 * Math.min(1, Math.max(0, level))) * 100) / 100)
  }
  return out
}

const LABELS: Readonly<Record<HudViewState, string>> = {
  starting: 'Getting ready',
  listening: 'Listening',
  thinking: 'Writing it down',
  inserting: 'Typing',
  done: 'Done',
  failed: 'Not typed'
}

/** How much of the running line fits in the pill. The newest words stay. */
export const HUD_PARTIAL_CHARS = 42

export function partialLabel(text: string): string {
  const trimmed = text.replace(/\s+/g, ' ').trim()
  if (trimmed.length <= HUD_PARTIAL_CHARS) return trimmed
  return trimmed.slice(trimmed.length - HUD_PARTIAL_CHARS).trimStart()
}

/** The words next to the meter. A failure shows its own sentence; every other state a fixed word. */
export function viewLabel(view: DictationHudView): string {
  if (view.state === 'failed' && view.message) return view.message
  return LABELS[view.state]
}

/** What a failed getUserMedia means, from the error's name only. */
export function failureForError(error: unknown): HudFailureReason {
  const name = typeof (error as { name?: unknown } | null)?.name === 'string' ? (error as { name: string }).name : ''
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') return 'denied'
  if (name === 'NotFoundError' || name === 'OverconstrainedError' || name === 'DevicesNotFoundError') return 'missing'
  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') return 'busy'
  return 'unavailable'
}
