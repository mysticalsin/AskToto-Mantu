import { useEffect, useRef } from 'react'
import type { AnswerState } from '../state'
import { playClick, playCue, setSoundsEnabled } from './sound'

/**
 * The interface-sound effects of the overlay, in the order App ran them inline: a cue when an Ask answer
 * finishes or fails, the master "Interface sounds" switch, and one global soft click on any button press.
 *
 * A user cancel (completion 'incomplete' with no error) is silent. Live copilot suggestions stay silent (ambient).
 */
export function useAppSoundCues(
  askAnswer: AnswerState | null,
  soundCues: boolean | undefined,
  uiSounds: boolean | undefined,
  recapAnswer: AnswerState | null = null
): void {
  // The summary has its own slot, so it and a question each chime once when they end.
  useAnswerCue(askAnswer, soundCues)
  useAnswerCue(recapAnswer, soundCues)

  // Master interface-sounds switch (default on): keep the sound module in sync with the setting.
  useEffect(() => {
    setSoundsEnabled(uiSounds ?? true)
  }, [uiSounds])

  // Soft click feedback on any button press — one global listener; playClick()/playCue() self-gate on the
  // master "Interface sounds" switch, so turning it off silences clicks and Speak to Text audio everywhere.
  useEffect(() => {
    const onClick = (e: MouseEvent): void => {
      const el = e.target as HTMLElement | null
      const btn = el?.closest('button')
      if (!btn) return
      if (btn.hasAttribute('data-bar-speak-to-write')) playCue('listen')
      else playClick()
    }
    window.addEventListener('click', onClick)
    return () => window.removeEventListener('click', onClick)
  }, [])
}

function useAnswerCue(answer: AnswerState | null, soundCues: boolean | undefined): void {
  // Ambient auto-answer stays until the person clicks (clearAnswer / back) or a new question replaces it
  // (new user ask, or a new ambient suggestion). No TTL. No max-age. Never auto-send.
  // Subtle sound cue when an Ask answer finishes (ready) or fails (error). Fires once on the
  // streaming→done edge, gated by the soundCues setting.
  const prevStreamingRef = useRef(false)
  useEffect(() => {
    const a = answer
    const streaming = a?.streaming ?? false
    if (prevStreamingRef.current && !streaming && a) {
      // Only chime on a real completion/error — not when the user cancelled (streaming cleared, no error).
      const cancelled = a.completion === 'incomplete' && !a.error
      if (!cancelled && a.outputIntent !== 'ambient' && (soundCues ?? true)) {
        playCue(a.error ? 'error' : 'ready')
      }
    }
    prevStreamingRef.current = streaming
  }, [answer, soundCues])
}
