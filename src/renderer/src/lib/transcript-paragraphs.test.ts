import { describe, expect, it } from 'vitest'
import type { TranscriptLine } from '@shared/ipc'
import { PARAGRAPH_GAP_MS, PARAGRAPH_MAX_CHARS, groupTranscriptParagraphs } from './transcript-paragraphs'
import { AT_END_PX, isScrolledToEnd } from './scroll-at-end'

const line = (
  t: number,
  text: string,
  speaker: TranscriptLine['speaker'] = 'them',
  extra: Partial<TranscriptLine> = {}
): TranscriptLine => ({ speaker, text, t, ...extra })

describe('LISTEN-AC-21 transcript paragraphs', () => {
  it('groups consecutive same-speaker lines', () => {
    const [p, ...rest] = groupTranscriptParagraphs([line(1000, 'so the plan'), line(2000, 'is to ship')])
    expect(rest).toEqual([])
    expect(p?.lines.map((l) => l.text)).toEqual(['so the plan', 'is to ship'])
    expect(p?.pending).toBeNull()
  })

  it('splits on a speaker change', () => {
    const out = groupTranscriptParagraphs([line(1000, 'a', 'them'), line(2000, 'b', 'you'), line(3000, 'c', 'them')])
    expect(out.map((p) => p.speaker)).toEqual(['them', 'you', 'them'])
  })

  it('splits on a name change and treats undefined as equal', () => {
    const out = groupTranscriptParagraphs([
      line(1000, 'a', 'them'),
      line(2000, 'b', 'them'),
      line(3000, 'c', 'them', { name: 'Ana' }),
      line(4000, 'd', 'them', { name: 'Ana' }),
      line(5000, 'e', 'them', { name: 'Bo' })
    ])
    expect(out.map((p) => p.lines.length)).toEqual([2, 2, 1])
  })

  it('splits when the gap is over 8 s and keeps exactly 8 s together', () => {
    const joined = groupTranscriptParagraphs([line(0, 'a'), line(PARAGRAPH_GAP_MS, 'b')])
    expect(joined).toHaveLength(1)
    const split = groupTranscriptParagraphs([line(0, 'a'), line(PARAGRAPH_GAP_MS + 1, 'b')])
    expect(split).toHaveLength(2)
  })

  it('splits when the joined text would pass 360 characters', () => {
    const fits = 'x'.repeat(PARAGRAPH_MAX_CHARS - 2) // 358 + 1 + 1 = 360
    expect(groupTranscriptParagraphs([line(0, fits), line(1000, 'y')])).toHaveLength(1)
    expect(groupTranscriptParagraphs([line(0, fits), line(1000, 'yy')])).toHaveLength(2)
  })

  it('attaches a same-speaker partial as pending', () => {
    const [p, ...rest] = groupTranscriptParagraphs([
      line(1000, 'done'),
      line(2000, 'half way', 'them', { provisional: true })
    ])
    expect(rest).toEqual([])
    expect(p?.lines).toHaveLength(1)
    expect(p?.pending?.text).toBe('half way')
  })

  it('starts its own paragraph for another speaker partial', () => {
    const out = groupTranscriptParagraphs([line(1000, 'done', 'them'), line(2000, '…', 'you', { provisional: true })])
    expect(out).toHaveLength(2)
    expect(out[1]?.lines).toEqual([])
    expect(out[1]?.pending?.text).toBe('…')
    expect(out[1]?.speaker).toBe('you')
  })

  it('starts a new paragraph for a committed line after a pending one', () => {
    const out = groupTranscriptParagraphs([
      line(1000, 'done'),
      line(2000, 'half', 'them', { provisional: true }),
      line(3000, 'next')
    ])
    expect(out).toHaveLength(2)
    expect(out[1]?.lines.map((l) => l.text)).toEqual(['next'])
  })

  it('keeps the key stable when a line is appended', () => {
    const base = [line(1000, 'a'), line(2000, 'b')]
    const before = groupTranscriptParagraphs(base)[0]?.key
    const after = groupTranscriptParagraphs([...base, line(3000, 'c')])[0]?.key
    expect(after).toBe(before)
    expect(before).toBe('1000-0')
  })

  it('uses the absolute start index in keys', () => {
    const out = groupTranscriptParagraphs([line(1000, 'a', 'them'), line(2000, 'b', 'you')], 40)
    expect(out.map((p) => p.key)).toEqual(['1000-40', '2000-41'])
  })
})

describe('LISTEN-AC-23 isScrolledToEnd', () => {
  const el = (scrollTop: number) => ({ scrollHeight: 1000, clientHeight: 240, scrollTop })
  it('is true within AT_END_PX of the end and false beyond it', () => {
    expect(isScrolledToEnd(el(760))).toBe(true)
    expect(isScrolledToEnd(el(760 - AT_END_PX))).toBe(true)
    expect(isScrolledToEnd(el(760 - AT_END_PX - 1))).toBe(false)
    expect(isScrolledToEnd(el(0))).toBe(false)
  })
})
