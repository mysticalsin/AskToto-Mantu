import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { TranscriptLine } from '@shared/transcript-line'
import { withoutProvisionalCaptions, withoutSettledDraft, withoutUnstablePartialTail } from './listen-captions'

const line = (
  speaker: TranscriptLine['speaker'],
  text: string,
  t: number,
  provisional?: true
): TranscriptLine => ({
  speaker,
  text,
  t,
  ...(provisional ? { provisional } : {})
})

describe('withoutUnstablePartialTail', () => {
  it('shows the first preview whole', () => {
    expect(withoutUnstablePartialTail('Ask not', false)).toBe('Ask not')
  })

  it('holds back the newest word once a draft is already showing', () => {
    expect(withoutUnstablePartialTail('Ask not what your customers', true)).toBe('Ask not what your')
  })

  it('keeps a one-word follow-up', () => {
    expect(withoutUnstablePartialTail('Yes', true)).toBe('Yes')
  })
})

describe('withoutSettledDraft', () => {
  const lines = [
    line('you', 'Earlier point.', 1),
    line('them', 'Ask not', 2, true),
    line('you', 'Still drafting', 3, true)
  ]

  it('keeps the draft while a preview is still arriving', () => {
    expect(withoutSettledDraft(lines, 'them', true, false)).toBe(lines)
  })

  it('keeps every line when the finished window committed', () => {
    expect(withoutSettledDraft(lines, 'them', false, true)).toBe(lines)
  })

  it('retires only that speaker when the finished window produced nothing', () => {
    expect(withoutSettledDraft(lines, 'them', false, false)).toEqual([
      line('you', 'Earlier point.', 1),
      line('you', 'Still drafting', 3, true)
    ])
  })

  it('returns the same list when that speaker has no draft', () => {
    const confirmed = [line('them', 'On the record.', 4)]
    expect(withoutSettledDraft(confirmed, 'them', false, false)).toBe(confirmed)
  })
})

describe('withoutProvisionalCaptions', () => {
  it('drops every draft when the meeting ends', () => {
    const lines = [line('you', 'Saved.', 1), line('them', '…', 2, true), line('you', 'Ask not', 3, true)]
    expect(withoutProvisionalCaptions(lines)).toEqual([line('you', 'Saved.', 1)])
  })

  it('returns the same list when every line is confirmed', () => {
    const lines = [line('you', 'Saved.', 1)]
    expect(withoutProvisionalCaptions(lines)).toBe(lines)
  })
})

describe('listen wires draft retirement', () => {
  const src = readFileSync(new URL('./listen.ts', import.meta.url), 'utf8')

  it('retires a draft when Parakeet, Apple Speech, or Whisper finish a window with nothing to keep', () => {
    expect(src).toContain('retireUncommittedDraft(job.speaker, !!job.partial, false)')
    expect(src).toContain('retireUncommittedDraft(job.speaker, !!job.partial, committed)')
    expect(src).toContain('retireUncommittedDraft(whisperSpeaker, !!m.partial, committedAt !== null)')
  })

  it('drops drafts still on screen when the meeting ends or the worker crashes', () => {
    expect(src.match(/dropDraftsAtMeetingEnd\(\)/g)?.length).toBe(2)
  })
})
