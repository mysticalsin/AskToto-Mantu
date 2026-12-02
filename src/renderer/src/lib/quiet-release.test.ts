import { afterEach, describe, expect, it } from 'vitest'
import type { PublicSettings } from '@shared/ipc'
import type { QuietDeferredBatch } from '@shared/quiet-mode-settings'
import { fieldContext, noDecisionAsk } from './ask-context'
import type { AnswerState } from './ask-types'
import { noteMeetingSendChoice } from './meeting-send-consent'
import { quietReleaseAsk } from './quiet-release'

function batch(channels: QuietDeferredBatch['channels']): QuietDeferredBatch {
  return { channels, startedAtMs: 1, releasedAtMs: 2 }
}

const settings = (over: Partial<PublicSettings> = {}): PublicSettings =>
  ({
    autoSuggest: true,
    providerReady: false,
    localSuggestReady: false,
    localFallbackReady: false,
    ...over
  }) as PublicSettings

const streaming = { streaming: true } as AnswerState

let n = 0
const seeded: string[] = []

function meetingId(label: string): string {
  n += 1
  return `quiet-release-${label}-${n}`
}

function seed(id: string, choice: 'agree' | 'decline'): void {
  noteMeetingSendChoice(id, choice)
  seeded.push(id)
}

afterEach(() => {
  for (const id of seeded) noteMeetingSendChoice(id, 'decline')
  seeded.length = 0
})

const autoAnswerReady = {
  listening: true,
  settings: settings({ providerReady: true }),
  suggestAnswer: null
}

describe('quietReleaseAsk auto-answer consent', () => {
  it('does not fire autoAnswerCard without an agree, even when providerReady', () => {
    const id = meetingId('no-agree')
    expect(quietReleaseAsk(batch(['autoAnswerCard']), { ...autoAnswerReady, meetingId: id })).toBeNull()
  })

  it('does not fire autoAnswerCard when meetingId is missing or empty', () => {
    seed(meetingId('other'), 'agree')
    expect(quietReleaseAsk(batch(['autoAnswerCard']), autoAnswerReady)).toBeNull()
    expect(quietReleaseAsk(batch(['autoAnswerCard']), { ...autoAnswerReady, meetingId: '' })).toBeNull()
  })

  it('returns noDecisionAsk after agree', () => {
    const id = meetingId('agree')
    seed(id, 'agree')
    expect(quietReleaseAsk(batch(['autoAnswerCard']), { ...autoAnswerReady, meetingId: id })).toEqual(noDecisionAsk())
  })

  it('does not fire autoAnswerCard after decline', () => {
    const id = meetingId('decline')
    seed(id, 'decline')
    expect(quietReleaseAsk(batch(['autoAnswerCard']), { ...autoAnswerReady, meetingId: id })).toBeNull()
  })
})

describe('quietReleaseAsk proactive suggestion', () => {
  const suggest = {
    mode: 'suggest' as const,
    outputIntent: 'ambient' as const,
    context: fieldContext('conversation')
  }

  it.each([
    'providerReady',
    'localSuggestReady',
    'localFallbackReady'
  ] as const)('does not require consent when %s is set', (flag) => {
    const id = meetingId(flag)
    expect(
      quietReleaseAsk(batch(['proactiveSuggestion']), {
        listening: true,
        settings: settings({ [flag]: true }),
        suggestAnswer: null,
        meetingId: id
      })
    ).toEqual(suggest)
  })
})

describe('quietReleaseAsk live gates', () => {
  it('returns null when not listening, autoSuggest is off, or an answer is already streaming', () => {
    const id = meetingId('gated')
    seed(id, 'agree')
    const ready = { settings: settings({ providerReady: true }), meetingId: id }
    expect(quietReleaseAsk(batch(['autoAnswerCard']), { ...ready, listening: false, suggestAnswer: null })).toBeNull()
    expect(
      quietReleaseAsk(batch(['autoAnswerCard']), {
        ...ready,
        listening: true,
        settings: settings({ providerReady: true, autoSuggest: false }),
        suggestAnswer: null
      })
    ).toBeNull()
    expect(
      quietReleaseAsk(batch(['autoAnswerCard']), {
        ...ready,
        listening: true,
        suggestAnswer: streaming
      })
    ).toBeNull()
  })

  it('falls through from autoAnswerCard without providerReady to proactiveSuggestion', () => {
    const id = meetingId('fallback')
    seed(id, 'agree')
    expect(
      quietReleaseAsk(batch(['autoAnswerCard', 'proactiveSuggestion']), {
        listening: true,
        settings: settings({ localSuggestReady: true }),
        suggestAnswer: null,
        meetingId: id
      })
    ).toEqual({
      mode: 'suggest',
      outputIntent: 'ambient',
      context: fieldContext('conversation')
    })
  })
})
