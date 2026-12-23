import { describe, expect, it } from 'vitest'
import type { TranscriptLine } from '../transcript-line'
import { COACH_WINDOW_MAX_LINES } from './analysis'
import { recentWindow } from './trigger'

describe('recentWindow', () => {
  it('sends no more lines than the request accepts, keeping the newest', () => {
    const lines: TranscriptLine[] = Array.from({ length: 120 }, (_, i) => ({
      speaker: i % 2 ? 'you' : 'them',
      text: `line ${i}`,
      t: 1_000 + i * 500
    }))
    const sent = recentWindow(lines)
    expect(sent).toHaveLength(COACH_WINDOW_MAX_LINES)
    expect(sent[sent.length - 1]?.text).toBe('line 119')
  })
})
