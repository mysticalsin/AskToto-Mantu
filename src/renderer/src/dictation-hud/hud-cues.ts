/**
 * The dictation HUD's procedural WebAudio earcons (R10): zero external audio files.
 *
 * Every cue is synthesized cleanly with soft attack/decay envelopes, quiet (`<= CUE_PEAK`) and brief
 * (`<= CUE_TOTAL_MAX_S`), so a cue that reaches the microphone stays far below speech and cannot be mistaken
 * for a spoken word.
 *
 * Cues:
 * - `start`: rising fifth pair
 * - `stop`: falling pair
 * - `lock`: ascending C-major triad (523 / 659 / 784 Hz) for hands-free lock
 * - `done`: soft A-major chord (440 / 554 / 659 Hz)
 * - `warning`: subtle alert pair (440 / 523 Hz)
 * - `command`: crisp FM shimmer
 * - `error`: low double tone (180 / 150 Hz)
 */
import type { HudCueKind, HudViewState } from '@shared/dictation-hud'

export type HudCue = HudCueKind

/** Gain of the loudest moment of any cue. */
export const CUE_PEAK = 0.05
/** No cue lasts longer than this, in seconds. */
export const CUE_TOTAL_MAX_S = 0.2

export interface CueNote {
  readonly hz: number
  /** Seconds after the cue starts. */
  readonly at: number
  readonly dur: number
  readonly wave?: OscillatorType
  /** Optional FM shimmer modulator frequency (Hz) and modulation depth (Hz). */
  readonly fmHz?: number
  readonly fmDepth?: number
}

const NOTES: Readonly<Record<HudCue, readonly CueNote[]>> = {
  start: [
    { hz: 523.25, at: 0, dur: 0.06, wave: 'sine' },
    { hz: 783.99, at: 0.055, dur: 0.08, wave: 'sine' }
  ],
  stop: [
    { hz: 659.25, at: 0, dur: 0.06, wave: 'sine' },
    { hz: 440, at: 0.055, dur: 0.08, wave: 'sine' }
  ],
  lock: [
    { hz: 523, at: 0, dur: 0.06, wave: 'sine' },
    { hz: 659, at: 0.045, dur: 0.065, wave: 'sine' },
    { hz: 784, at: 0.09, dur: 0.09, wave: 'sine' }
  ],
  done: [
    { hz: 440, at: 0, dur: 0.14, wave: 'sine' },
    { hz: 554.37, at: 0.01, dur: 0.14, wave: 'sine' },
    { hz: 659.25, at: 0.02, dur: 0.15, wave: 'sine' }
  ],
  warning: [
    { hz: 440, at: 0, dur: 0.07, wave: 'triangle' },
    { hz: 523, at: 0.075, dur: 0.08, wave: 'triangle' }
  ],
  command: [
    { hz: 880, at: 0, dur: 0.09, wave: 'sine', fmHz: 1760, fmDepth: 95 },
    { hz: 1318.5, at: 0.055, dur: 0.095, wave: 'sine' }
  ],
  error: [
    { hz: 180, at: 0, dur: 0.075, wave: 'triangle' },
    { hz: 150, at: 0.085, dur: 0.085, wave: 'triangle' }
  ]
}

export function cueNotes(cue: HudCue): readonly CueNote[] {
  return NOTES[cue]
}

/** What a change of view sounds like, or null for silence. Pure. */
export function cueForView(previous: HudViewState | null, next: HudViewState): HudCue | null {
  if (next === previous) return null
  if (next === 'listening') return 'start'
  if (next === 'thinking' && previous === 'listening') return 'stop'
  if (next === 'failed') return 'error'
  return null
}

/** The part of an AudioContext a cue needs, so a test can stand in for it. */
export type CueContext = Pick<
  AudioContext,
  'currentTime' | 'state' | 'resume' | 'destination' | 'createOscillator' | 'createGain'
>

/** Play one synthesized cue. Never throws: a page with no audio output simply stays silent. */
export function playCue(ctx: CueContext, cue: HudCue): void {
  try {
    if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined)
    const t0 = ctx.currentTime
    const notes = NOTES[cue]
    const scale = notes.length >= 3 ? CUE_PEAK * 0.72 : CUE_PEAK
    for (const note of notes) {
      const osc = ctx.createOscillator()
      osc.type = note.wave ?? 'sine'
      osc.frequency.value = note.hz
      const gain = ctx.createGain()
      const begin = t0 + note.at
      const stopAt = begin + note.dur + 0.01
      gain.gain.setValueAtTime(0.0001, begin)
      gain.gain.linearRampToValueAtTime(scale, begin + 0.008)
      gain.gain.exponentialRampToValueAtTime(0.0001, begin + note.dur)
      osc.connect(gain).connect(ctx.destination)

      // Optional FM shimmer modulator (used by `command`) when the AudioParam supports modulation.
      if (note.fmHz && note.fmDepth && typeof osc.frequency === 'object' && osc.frequency !== null) {
        try {
          const mod = ctx.createOscillator()
          const modGain = ctx.createGain()
          mod.type = 'sine'
          mod.frequency.value = note.fmHz
          modGain.gain.setValueAtTime(note.fmDepth, begin)
          modGain.gain.exponentialRampToValueAtTime(1, begin + note.dur)
          mod.connect(modGain).connect(osc.frequency as unknown as AudioNode)
          mod.start(begin)
          mod.stop(stopAt)
        } catch {
          /* minimal AudioContext test double: skip FM sideband cleanly */
        }
      }

      osc.start(begin)
      osc.stop(stopAt)
    }
  } catch {
    /* audio unavailable: stay silent */
  }
}
