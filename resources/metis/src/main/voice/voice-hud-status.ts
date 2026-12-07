/**
 * The voice turn as the standalone indicator draws it. Pure.
 *
 * With the Métis window hidden, a hold-to-talk turn has no pill to show it in, so the small indicator window draws it
 * instead, from the same snapshot the pill reads. It carries a state and the fixed sentence main already chose, never a
 * turn id, speech or text. States the pill owns after the turn (proposing, confirming, executing, done, uncertain) hide
 * the indicator: by then the turn has ended and the outcome belongs to the card.
 */
import { DICTATION_STATUS_MESSAGE_MAX, type DictationStatus } from '@shared/dictation-status'
import type { VoiceStateSnapshot } from '@shared/voice/voice-turn'

export function voiceHudStatus(snapshot: VoiceStateSnapshot): DictationStatus {
  const state = ((): DictationStatus['state'] => {
    switch (snapshot.state) {
      case 'off':
        return 'off'
      case 'listening':
        // The microphone is not live until the capture host says so; "Listening" before that would lose words.
        return snapshot.capturing === false ? 'starting' : 'listening'
      case 'thinking':
        return 'thinking'
      case 'failed':
        return 'failed'
      default:
        return 'idle'
    }
  })()
  return {
    revision: snapshot.revision,
    state,
    message: state === 'failed' && snapshot.message ? snapshot.message.slice(0, DICTATION_STATUS_MESSAGE_MAX) : null,
    enabled: snapshot.enabled,
    shortcut: snapshot.shortcut
  }
}
