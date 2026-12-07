import { describe, expect, it } from 'vitest'
import { VOICE_OUTCOME_COPY, voiceOutcomeNotice } from './voice-outcome-notice'
import type { VoiceTurnOutcome } from './voice-turn-handler'

describe('spoken action feedback', () => {
  it('says something for each outcome the person would otherwise never see', () => {
    const cases: Array<[VoiceTurnOutcome, string | null]> = [
      [{ kind: 'ask', delivered: true }, null],
      [{ kind: 'ask', delivered: false }, VOICE_OUTCOME_COPY.askLost],
      [{ kind: 'unsupported' }, VOICE_OUTCOME_COPY.unsupported],
      [{ kind: 'stale' }, null],
      [{ kind: 'cancelled' }, VOICE_OUTCOME_COPY.cancelled],
      [{ kind: 'incomplete', missing: 'title' }, VOICE_OUTCOME_COPY.incomplete],
      [{ kind: 'action', result: { status: 'refused', reason: 'owner_hidden' } as never }, VOICE_OUTCOME_COPY.refused],
      [{ kind: 'action', result: { status: 'uncertain', actionId: 'x' } as never }, VOICE_OUTCOME_COPY.uncertain],
      [{ kind: 'action', result: { status: 'failed', actionId: 'x' } as never }, VOICE_OUTCOME_COPY.failed],
      [{ kind: 'action', result: { status: 'done', actionId: 'x' } as never }, VOICE_OUTCOME_COPY.done],
      // a proposal shows its own card, and a revoked turn already said why
      [{ kind: 'action', result: { status: 'needs_confirmation', actionId: 'x' } as never }, null],
      [{ kind: 'action', result: { status: 'refused', reason: 'turn_ended', actionId: 'x' } as never }, null]
    ]
    for (const [outcome, expected] of cases) expect(voiceOutcomeNotice(outcome)).toBe(expected)
  })

  it('never carries speech, a title or a query, and uses no dash', () => {
    for (const value of Object.values(VOICE_OUTCOME_COPY)) {
      expect(value).not.toMatch(/[–—]/)
      expect(value.length).toBeLessThan(120)
    }
  })
})
