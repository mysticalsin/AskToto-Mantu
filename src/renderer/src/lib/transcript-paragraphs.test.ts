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

describe('LISTEN-AC-27 transcript paragraphs', () => {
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

  it('splits on a name change and treats an unknown name as compatible', () => {
    const out = groupTranscriptParagraphs([
      line(1000, 'a', 'them'),
      line(2000, 'b', 'them'),
      line(3000, 'c', 'them', { name: 'Ana' }),
      line(4000, 'd', 'them', { name: 'Ana' }),
      line(5000, 'e', 'them', { name: 'Bo' })
    ])
    expect(out.map((p) => p.lines.length)).toEqual([4, 1])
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

  it('renders partials after committed text, whatever their position in the array', () => {
    const out = groupTranscriptParagraphs([
      line(1000, 'done'),
      line(2000, 'half', 'them', { provisional: true }),
      line(3000, 'next')
    ])
    expect(out).toHaveLength(1)
    expect(out[0]?.lines.map((l) => l.text)).toEqual(['done', 'next'])
    expect(out[0]?.pending?.text).toBe('half')
  })

  it('keeps an interleaved partial attached to its own speaker', () => {
    const out = groupTranscriptParagraphs([
      line(1000, 'A', 'them'),
      line(2000, 'Q', 'you', { provisional: true }),
      line(3000, "P'", 'them', { provisional: true })
    ])
    expect(out.map((p) => [p.speaker, p.lines.length, p.pending?.text ?? null])).toEqual([
      ['them', 1, "P'"],
      ['you', 0, 'Q']
    ])
  })

  it('keeps one paragraph when a name attaches late and splits on two different names', () => {
    const late = groupTranscriptParagraphs([
      line(1000, 'a', 'them'),
      line(2000, 'b', 'them', { name: 'Ana' }),
      line(3000, 'c', 'them')
    ])
    expect(late).toHaveLength(1)
    expect(late[0]?.name).toBe('Ana')
    const split = groupTranscriptParagraphs([
      line(1000, 'a', 'them', { name: 'Ana' }),
      line(2000, 'b', 'them', { name: 'Bo' })
    ])
    expect(split).toHaveLength(2)
    const pendingNamed = groupTranscriptParagraphs([
      line(1000, 'a', 'them', { name: 'Ana' }),
      line(2000, 'p', 'them', { provisional: true })
    ])
    expect(pendingNamed).toHaveLength(1)
    expect(pendingNamed[0]?.pending?.text).toBe('p')
    expect(pendingNamed[0]?.name).toBe('Ana')
  })

  it('applies the gap and length rules to a partial', () => {
    const late = groupTranscriptParagraphs([
      line(1000, 'a', 'them'),
      line(1000 + PARAGRAPH_GAP_MS + 1, 'p', 'them', { provisional: true })
    ])
    expect(late.map((p) => [p.lines.length, p.pending?.text ?? null, p.key])).toEqual([
      [1, null, 'c-1000'],
      [0, 'p', 'p-them']
    ])
    const onTime = groupTranscriptParagraphs([
      line(1000, 'a', 'them'),
      line(1000 + PARAGRAPH_GAP_MS, 'p', 'them', { provisional: true })
    ])
    expect(onTime).toHaveLength(1)
    const fits = 'x'.repeat(PARAGRAPH_MAX_CHARS - 2)
    expect(groupTranscriptParagraphs([line(0, fits), line(1000, 'y', 'them', { provisional: true })])).toHaveLength(1)
    const long = groupTranscriptParagraphs([line(0, fits), line(1000, 'yy', 'them', { provisional: true })])
    expect(long.map((p) => [p.lines.length, p.pending?.text ?? null])).toEqual([
      [1, null],
      [0, 'yy']
    ])
  })

  it('shows only the latest provisional line per speaker under the key p-<speaker>', () => {
    const out = groupTranscriptParagraphs([
      line(1000, '…', 'them', { provisional: true }),
      line(1500, 'partial text', 'them', { provisional: true })
    ])
    expect(out).toHaveLength(1)
    expect(out[0]?.pending?.text).toBe('partial text')
    expect(out[0]?.key).toBe('p-them')
    const named = groupTranscriptParagraphs([line(1500, 'partial text', 'them', { provisional: true, name: 'Ana' })])
    expect(named[0]?.key).toBe('p-them')
  })

  it('keeps a live partial when a later placeholder follows it', () => {
    const out = groupTranscriptParagraphs([
      line(1000, 'live partial', 'them', { provisional: true }),
      line(1500, '…', 'them', { provisional: true })
    ])
    expect(out).toHaveLength(1)
    expect(out[0]?.pending?.text).toBe('live partial')
  })

  it('shows the newer provisional by t even when it comes first in the array', () => {
    const out = groupTranscriptParagraphs([
      line(2000, 'newer', 'them', { provisional: true }),
      line(1000, 'older', 'them', { provisional: true })
    ])
    expect(out).toHaveLength(1)
    expect(out[0]?.pending?.text).toBe('newer')
  })

  it('orders pending-only paragraphs by the latest update of each speaker', () => {
    const out = groupTranscriptParagraphs([
      line(1000, 'a1', 'them', { provisional: true }),
      line(2000, 'b1', 'you', { provisional: true }),
      line(3000, 'a2', 'them', { provisional: true })
    ])
    expect(out.map((p) => [p.speaker, p.pending?.text])).toEqual([
      ['you', 'b1'],
      ['them', 'a2']
    ])
  })

  it('renders a partial whose speaker differs from the tail after the committed text', () => {
    const out = groupTranscriptParagraphs([line(1000, 'x', 'you', { provisional: true }), line(2000, 'y', 'them')])
    expect(out.map((p) => [p.speaker, p.lines.length, p.pending?.text ?? null])).toEqual([
      ['them', 1, null],
      ['you', 0, 'x']
    ])
  })

  it('does not rename a committed paragraph from a named pending line', () => {
    const [p] = groupTranscriptParagraphs([
      line(1000, 'a', 'them'),
      line(2000, 'p', 'them', { provisional: true, name: 'Ana' })
    ])
    expect(p?.name).toBeUndefined()
    expect(p?.lines[0]?.name).toBeUndefined()
  })

  it('leaves later keys unchanged when the first line is trimmed and the top run is another speaker', () => {
    const base = [line(1000, 'a', 'you'), line(2000, 'b', 'them'), line(3000, 'c', 'them'), line(4000, 'd', 'you')]
    const keys = (ls: TranscriptLine[]) => groupTranscriptParagraphs(ls).map((p) => p.key)
    expect(keys(base)).toEqual(['c-1000', 'c-2000', 'c-4000'])
    expect(keys(base.slice(1))).toEqual(['c-2000', 'c-4000'])
  })

  it('keeps keys stable on append, on trimming the first line, and on a partial update', () => {
    const base = [line(1000, 'a', 'them'), line(2000, 'b', 'you'), line(3000, 'c', 'them')]
    const keys = (ls: TranscriptLine[]) => groupTranscriptParagraphs(ls).map((p) => p.key)
    expect(keys(base)).toEqual(['c-1000', 'c-2000', 'c-3000'])
    expect(keys([...base, line(4000, 'd', 'them')])).toEqual(['c-1000', 'c-2000', 'c-3000'])
    expect(keys([...base, line(20_000, 'd', 'you')])).toEqual(['c-1000', 'c-2000', 'c-3000', 'c-20000'])
    expect(keys(base.slice(1))).toEqual(['c-2000', 'c-3000'])
    const withPartial = (text: string) => [...base, line(9000, text, 'you', { provisional: true })]
    expect(keys(withPartial('x'))).toEqual(keys(withPartial('x y')))
    expect(keys(withPartial('x'))[3]).toBe('p-you')
  })
})

describe('LISTEN-AC-29 isScrolledToEnd', () => {
  const el = (scrollTop: number) => ({ scrollHeight: 1000, clientHeight: 240, scrollTop })
  it('is true within AT_END_PX of the end and false beyond it', () => {
    expect(isScrolledToEnd(el(760))).toBe(true)
    expect(isScrolledToEnd(el(760 - AT_END_PX))).toBe(true)
    expect(isScrolledToEnd(el(760 - AT_END_PX - 1))).toBe(false)
    expect(isScrolledToEnd(el(0))).toBe(false)
  })
})
