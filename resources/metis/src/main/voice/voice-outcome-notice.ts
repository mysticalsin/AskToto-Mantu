/**
 * The one short sentence a finished voice turn says when nothing else on screen would. Pure.
 *
 * A spoken question shows its answer in the Ask view, and a spoken create shows its confirmation card, so those need
 * nothing here. The rest (an action done, refused, failed or unproven, a question that could not be delivered, a request
 * Métis does not understand) used to end silently. The sentences are fixed, carry no speech, title, query or app name,
 * and use no dash.
 */
import type { VoiceTurnOutcome } from './voice-turn-handler'

export const VOICE_OUTCOME_COPY = {
  askLost: "Couldn't show your question. Try again.",
  unsupported: "Métis can't do that by voice yet.",
  cancelled: 'Cancelled.',
  incomplete: 'Say a little more, such as the title or what to look for.',
  refused: "Métis didn't do that. Open Métis and try again.",
  failed: "That didn't work. Nothing was changed.",
  uncertain: "Métis couldn't confirm it worked. Check before you try again.",
  done: 'Done.'
} as const

export function voiceOutcomeNotice(outcome: VoiceTurnOutcome): string | null {
  switch (outcome.kind) {
    case 'ask':
      return outcome.delivered ? null : VOICE_OUTCOME_COPY.askLost
    case 'unsupported':
      return VOICE_OUTCOME_COPY.unsupported
    case 'cancelled':
      return VOICE_OUTCOME_COPY.cancelled
    case 'incomplete':
      return VOICE_OUTCOME_COPY.incomplete
    case 'action': {
      const { result } = outcome
      if (result.status === 'refused') return result.reason === 'turn_ended' ? null : VOICE_OUTCOME_COPY.refused
      if (result.status === 'failed') return VOICE_OUTCOME_COPY.failed
      if (result.status === 'uncertain') return VOICE_OUTCOME_COPY.uncertain
      if (result.status === 'done') return VOICE_OUTCOME_COPY.done
      return null
    }
    default:
      // stale, clarify, clarify_ended and walkthrough carry their own surface.
      return null
  }
}
