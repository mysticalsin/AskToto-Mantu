import { describe, expect, it } from 'vitest'
import type { TranscriptLine } from './transcript-line'
import { mergeCarefulWindows, type CarefulWindow } from './careful-pass'

const line = (t: number, text: string, extra: Partial<TranscriptLine> = {}): TranscriptLine => ({
  speaker: 'them',
  text,
  t,
  ...extra
})

describe('mergeCarefulWindows', () => {
  it('replaces the live lines a careful window covers and keeps their speaker, name and timing', () => {
    const lines = [
      line(10_800, 'We should talk to Man to', { name: 'Marie Dupont', lang: 'English' }),
      line(13_900, 'about the roadmap')
    ]
    const windows: CarefulWindow[] = [
      { startMs: 8_000, endMs: 13_000, text: 'We should talk to Mantu about the roadmap.' }
    ]
    const out = mergeCarefulWindows(lines, windows, { speaker: 'them' })
    expect(out.lines).toEqual([
      {
        speaker: 'them',
        text: 'We should talk to Mantu about the roadmap.',
        t: 10_800,
        name: 'Marie Dupont',
        lang: 'English'
      }
    ])
    expect(out.replaced).toBe(2)
    expect(out.inserted).toBe(0)
  })

  it('never touches the other speaker channel, even when a window overlaps its lines', () => {
    const lines = [line(5_000, 'hello there', { speaker: 'you' }), line(30_000, 'hi', { speaker: 'them' })]
    const out = mergeCarefulWindows(lines, [{ startMs: 4_000, endMs: 5_500, text: 'Hello there, Pedro.' }], {
      speaker: 'them'
    })
    expect(out.lines.find((l) => l.speaker === 'you')?.text).toBe('hello there')
    expect(out.lines.filter((l) => l.speaker === 'them').map((l) => l.text)).toEqual(['Hello there, Pedro.', 'hi'])
    expect(out.inserted).toBe(1)
    expect(out.replaced).toBe(0)
  })

  it('keeps live text when the careful text is much shorter', () => {
    const live = line(10_000, 'En principe nous signons le contrat vendredi prochain avec le client')
    const out = mergeCarefulWindows(
      [live],
      [{ startMs: 2_000, endMs: 9_500, text: 'En principe nous signons' }],
      { speaker: 'them' }
    )
    expect(out.lines).toEqual([live])
    expect(out.keptLive).toBe(1)
  })

  it('does not mutate its inputs', () => {
    const lines = [line(5_000, 'abc')]
    const copy = JSON.parse(JSON.stringify(lines)) as TranscriptLine[]
    mergeCarefulWindows(lines, [{ startMs: 1_000, endMs: 5_000, text: 'ABC' }], { speaker: 'them' })
    expect(lines).toEqual(copy)
  })

  it('drops a duplicated word at a window boundary and keeps both commit times', () => {
    const lines = [
      line(5_000, 'please confirm the budget is three'),
      line(9_000, 'three point five million euros by friday')
    ]
    const windows: CarefulWindow[] = [
      { startMs: 1_000, endMs: 5_000, text: 'Please confirm the budget is three' },
      { startMs: 5_000, endMs: 9_000, text: 'three point five million euros by Friday.' }
    ]
    const out = mergeCarefulWindows(lines, windows, { speaker: 'them' })
    expect(out.lines.map((l) => l.t)).toEqual([5_000, 9_000])
    expect(out.lines.map((l) => l.text)).toEqual([
      'Please confirm the budget is three',
      'point five million euros by Friday.'
    ])
    expect(windows[1]?.startMs).toBe(5_000)
    expect(windows[1]?.endMs).toBe(9_000)
  })

  it('does not write a careful window that repeats the other channel at the same time', () => {
    const you = line(5_000, 'Please send the revised plan tomorrow.', { speaker: 'you' })
    const them = line(5_200, 'keep the live words here today')
    const out = mergeCarefulWindows(
      [you, them],
      [{ startMs: 4_000, endMs: 6_000, text: 'Please send the revised plan tomorrow.' }],
      { speaker: 'them' }
    )
    expect(out.lines).toEqual([you, them])
    expect(out.inserted).toBe(0)
    expect(out.replaced).toBe(0)
    const later = mergeCarefulWindows(
      [you],
      [{ startMs: 40_000, endMs: 46_000, text: 'Please send the revised plan tomorrow.' }],
      { speaker: 'them' }
    )
    expect(later.inserted).toBe(1)
    expect(later.lines.map((l) => l.text)).toEqual([
      'Please send the revised plan tomorrow.',
      'Please send the revised plan tomorrow.'
    ])
  })
})
