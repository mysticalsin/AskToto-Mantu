import { describe, expect, it } from 'vitest'
import type { TranscriptLine } from '../transcript-line'
import { talkShareView } from './talk-share'

const line = (speaker: TranscriptLine['speaker'], t: number, text: string): TranscriptLine =>
  ({ speaker, text, t }) as TranscriptLine

describe('talkShareView', () => {
  it('gives none for you-only lines, never a full share', () => {
    const lines = [line('you', 1_000, 'one two three four'), line('you', 5_000, 'five six seven eight')]
    expect(talkShareView(lines, { farSideHeard: true })).toEqual({ kind: 'none' })
  })

  it('gives none when nobody said anything', () => {
    expect(talkShareView([], { farSideHeard: true })).toEqual({ kind: 'none' })
  })

  it('gives mic-only when the far side is not heard, whatever the lines say', () => {
    const lines = [line('you', 1_000, 'one two three four'), line('them', 5_000, 'five six')]
    expect(talkShareView(lines, { farSideHeard: false })).toEqual({ kind: 'mic-only' })
    expect(talkShareView([line('you', 1_000, 'one two three four')], { farSideHeard: false })).toEqual({
      kind: 'mic-only'
    })
  })

  it('gives the rounded share of words when both sides spoke', () => {
    const lines = [line('you', 1_000, 'one two three'), line('them', 5_000, 'four five six seven')]
    expect(talkShareView(lines, { farSideHeard: true })).toEqual({ kind: 'you', pct: 43 })
  })

  it('ignores lines with no known speaker', () => {
    const lines = [
      line('you', 1_000, 'one two'),
      line('them', 2_000, 'three four'),
      line('unknown' as TranscriptLine['speaker'], 3_000, 'five six seven eight')
    ]
    expect(talkShareView(lines, { farSideHeard: true })).toEqual({ kind: 'you', pct: 50 })
  })
})
