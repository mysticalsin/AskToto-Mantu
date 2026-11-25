import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { TranscriptLine } from '@shared/transcript-line'
import { TalkShareChip } from './TalkShareChip'

const line = (speaker: TranscriptLine['speaker'], t: number, text: string): TranscriptLine =>
  ({ speaker, text, t }) as TranscriptLine
const html = (lines: TranscriptLine[]): string => renderToStaticMarkup(createElement(TalkShareChip, { lines }))

describe('TalkShareChip', () => {
  it('renders nothing when there are no lines', () => {
    expect(html([])).toBe('')
  })

  it('renders nothing when only you spoke, never "You spoke 100%"', () => {
    const out = html([line('you', 1_000, 'one two three four'), line('you', 9_000, 'five six seven eight')])
    expect(out).toBe('')
    expect(out).not.toContain('You spoke')
  })

  it('renders "You spoke N%" with the word counts in the title when both sides spoke', () => {
    const out = html([line('you', 1_000, 'one two three'), line('them', 5_000, 'four five six seven')])
    expect(out).toContain('You spoke 43%')
    expect(out).toContain('3 of 7 words')
  })

  it('turns amber from 70% up', () => {
    const out = html([line('you', 1_000, 'one two three four five six seven'), line('them', 9_000, 'eight nine three')])
    expect(out).toContain('You spoke 70%')
    expect(out).toContain('--color-warn')
    expect(html([line('you', 1_000, 'one two'), line('them', 5_000, 'three four')])).not.toContain('--color-warn')
  })
})
