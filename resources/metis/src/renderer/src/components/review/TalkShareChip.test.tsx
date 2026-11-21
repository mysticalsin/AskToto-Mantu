import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { TranscriptLine } from '@shared/transcript-line'
import { TalkShareChip } from './TalkShareChip'

const line = (speaker: TranscriptLine['speaker'], t: number, text: string): TranscriptLine =>
  ({ speaker, text, t }) as TranscriptLine
const html = (lines: TranscriptLine[], farSideCaptured?: boolean): string =>
  renderToStaticMarkup(createElement(TalkShareChip, { lines, farSideCaptured }))

describe('TalkShareChip', () => {
  it('renders nothing when there are no lines', () => {
    expect(html([])).toBe('')
  })

  it('says the other side was missing instead of "You spoke 100%" when it was not captured', () => {
    const lines = [line('you', 1_000, 'one two three four'), line('you', 9_000, 'five six seven eight')]
    const missing = html(lines, false)
    expect(missing).toContain('data-talk-share="missing"')
    expect(missing).toContain('wasn&#x27;t captured.')
    expect(missing).not.toContain('You spoke')
    expect(html(lines)).toContain('You spoke 100%')
  })

  it('renders "You spoke N%" with each person counted in the title when both sides spoke', () => {
    const out = html([line('you', 1_000, 'one two three'), line('them', 5_000, 'four five six seven')])
    expect(out).toContain('You spoke 43%')
    expect(out).toContain('You 3, Them 4 words')
  })

  it('turns amber from 70% up', () => {
    const out = html([line('you', 1_000, 'one two three four five six seven'), line('them', 9_000, 'eight nine three')])
    expect(out).toContain('You spoke 70%')
    expect(out).toContain('--color-warn')
    expect(html([line('you', 1_000, 'one two'), line('them', 5_000, 'three four')])).not.toContain('--color-warn')
  })
})
