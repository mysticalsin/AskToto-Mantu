/**
 * The dictation HUD's sounds: a short rising pair when listening begins, a falling pair when it ends and a low double
 * tone when a dictation could not finish. Synthesized (no asset files), very quiet and under a fifth of a second, so a
 * cue that reaches the microphone is far below speech and too brief for the recognizer to read as a word.
 *
 * The page asks `cueForView` what a view change should sound like and `playCue` to make it. Nothing here touches the
 * microphone or the audio graph of the capture.
 */
import type { HudViewState } from '@shared/dictation-hud'

export type HudCue = 'start' | 'stop' | 'error'

/** Gain of the loudest moment of any cue. */
export const CUE_PEAK = 0.05
/** No cue lasts longer than this, in seconds. */
export const CUE_TOTAL_MAX_S = 0.2

export interface CueNote {
  readonly hz: number
  /** Seconds after the cue starts. */
  readonly at: number
  readonly dur: number
}

const NOTES: Readonly<Record<HudCue, readonly CueNote[]>> = {
  start: [
    { hz: 660, at: 0, dur: 0.06 },
    { hz: 880, at: 0.06, dur: 0.07 }
  ],
  stop: [
    { hz: 880, at: 0, dur: 0.06 },
    { hz: 587, at: 0.06, dur: 0.08 }
  ],
  error: [
    { hz: 220, at: 0, dur: 0.07 },
    { hz: 196, at: 0.09, dur: 0.08 }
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
export type CueContext = Pick<AudioContext, 'currentTime' | 'state' | 'resume' | 'destination' | 'createOscillator' | 'createGain'>

/** Play one cue. Never throws: a page with no audio output simply stays silent. */
export function playCue(ctx: CueContext, cue: HudCue): void {
  try {
    if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined)
    const t0 = ctx.currentTime
    for (const note of NOTES[cue]) {
      const osc = ctx.createOscillator()
      osc.type = 'sine'
      osc.frequency.value = note.hz
      const gain = ctx.createGain()
      const begin = t0 + note.at
      gain.gain.setValueAtTime(0.0001, begin)
      gain.gain.linearRampToValueAtTime(CUE_PEAK, begin + 0.008)
      gain.gain.exponentialRampToValueAtTime(0.0001, begin + note.dur)
      osc.connect(gain).connect(ctx.destination)
      osc.start(begin)
      osc.stop(begin + note.dur + 0.01)
    }
  } catch {
    /* audio unavailable: stay silent */
  }
}
