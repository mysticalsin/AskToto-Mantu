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
  it('replaces the live lines a careful window covers and keeps their speaker label, name and timing', () => {
    const lines = [
      line(10_800, 'We should talk to Man to', { name: 'Marie Dupont', nameState: 'confirmed', lang: 'English' }),
      line(13_900, 'about the roadmap')
    ]
    const windows: CarefulWindow[] = [{ startMs: 8_000, endMs: 13_000, text: 'We should talk to Mantu about the roadmap.' }]
    const out = mergeCarefulWindows(lines, windows, { speaker: 'them' })
    expect(out.lines).toEqual([
      { speaker: 'them', text: 'We should talk to Mantu about the roadmap.', t: 10_800, name: 'Marie Dupont', nameState: 'confirmed', lang: 'English' }
    ])
    expect(out.replaced).toBe(2)
    expect(out.inserted).toBe(0)
  })

  it('never touches the other speaker channel, even when a window overlaps its lines', () => {
    const lines = [line(5_000, 'hello there', { speaker: 'you' }), line(30_000, 'hi', { speaker: 'them' })]
    const out = mergeCarefulWindows(lines, [{ startMs: 4_000, endMs: 5_500, text: 'Hello there, Pedro.' }], { speaker: 'them' })
    expect(out.lines.find((l) => l.speaker === 'you')?.text).toBe('hello there')
    expect(out.lines.filter((l) => l.speaker === 'them').map((l) => l.text)).toEqual(['Hello there, Pedro.', 'hi'])
    expect(out.inserted).toBe(1)
    expect(out.replaced).toBe(0)
  })

  it('inserts a window the live pass lost, on the requested channel, in time order', () => {
    const lines = [line(1_000, 'first'), line(20_000, 'last')]
    const out = mergeCarefulWindows(lines, [{ startMs: 9_000, endMs: 12_000, text: 'a lost middle sentence' }], { speaker: 'them' })
    expect(out.lines.map((l) => l.text)).toEqual(['first', 'a lost middle sentence', 'last'])
    expect(out.lines[1]).toMatchObject({ speaker: 'them', t: 9_000 })
    expect(out.inserted).toBe(1)
  })

  it('keeps live text when the careful pass found nothing, and never lets an empty window delete a line', () => {
    const lines = [line(5_000, 'keep me')]
    const out = mergeCarefulWindows(lines, [{ startMs: 3_000, endMs: 5_000, text: '   ' }], { speaker: 'them' })
    expect(out.lines).toEqual(lines)
    expect(out.replaced).toBe(0)
  })

  it('keeps live text when the careful text is much shorter: a long window can lose one of two languages', () => {
    const live = line(10_000, 'En principe nous signons le contrat vendredi prochain avec le client')
    const out = mergeCarefulWindows([live], [{ startMs: 2_000, endMs: 9_500, text: 'En principe nous signons' }], { speaker: 'them' })
    expect(out.lines).toEqual([live])
    expect(out.replaced).toBe(0)
    expect(out.inserted).toBe(0)
    expect(out.keptLive).toBe(1)
  })

  it('still takes a careful text that is only a little shorter, and any text for a very short live line', () => {
    const live = line(10_000, 'we should talk to Man to about the roadmap today')
    const out = mergeCarefulWindows([live], [{ startMs: 2_000, endMs: 9_500, text: 'We should talk to Mantu about the roadmap.' }], { speaker: 'them' })
    expect(out.lines[0].text).toBe('We should talk to Mantu about the roadmap.')
    const tiny = mergeCarefulWindows([line(5_000, 'yeah')], [{ startMs: 1_000, endMs: 4_800, text: 'Yes.' }], { speaker: 'them' })
    expect(tiny.lines[0].text).toBe('Yes.')
    expect(tiny.keptLive).toBe(0)
  })

  it('keeps a user-corrected name through a rewrite', () => {
    const lines = [line(5_000, 'maridu pont said', { name: 'Marie Dupont', nameState: 'corrected-by-user' })]
    const out = mergeCarefulWindows(lines, [{ startMs: 2_000, endMs: 4_800, text: 'Marie Dupont said' }], { speaker: 'them' })
    expect(out.lines[0]).toMatchObject({ text: 'Marie Dupont said', name: 'Marie Dupont', nameState: 'corrected-by-user' })
  })

  it('does not hand one line to two windows: it goes to the window that ended nearest to it', () => {
    const lines = [line(6_000, 'one line')]
    const out = mergeCarefulWindows(
      lines,
      [
        { startMs: 1_000, endMs: 4_000, text: 'first window' },
        { startMs: 4_500, endMs: 6_000, text: 'second window' }
      ],
      { speaker: 'them' }
    )
    expect(out.lines.map((l) => [l.t, l.text])).toEqual([
      [1_000, 'first window'],
      [6_000, 'second window']
    ])
    expect(out.replaced).toBe(1)
    expect(out.inserted).toBe(1)
  })

  it('leaves lines it cannot rewrite untouched: cloud-final speech lines and lines outside any window', () => {
    const far = line(90_000, 'far away')
    const out = mergeCarefulWindows([far], [{ startMs: 1_000, endMs: 3_000, text: 'unrelated' }], { speaker: 'them' })
    expect(out.lines.map((l) => l.text)).toEqual(['unrelated', 'far away'])
  })

  it('does not mutate its inputs', () => {
    const lines = [line(5_000, 'abc')]
    const copy = JSON.parse(JSON.stringify(lines))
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

  it('does not insert a stitched tail that is the other channel', () => {
    const them = line(5_000, 'We should ship the fix today.')
    const you = line(6_000, 'Please send the revised plan tomorrow.', { speaker: 'you' })
    const out = mergeCarefulWindows(
      [them, you],
      [
        { startMs: 1_000, endMs: 5_000, text: 'We should ship the fix today.' },
        { startMs: 5_000, endMs: 9_000, text: 'ship the fix today please send the revised plan tomorrow' },
        {
          startMs: 9_000,
          endMs: 14_000,
          text: 'please send the revised plan tomorrow we will review the budget on monday'
        }
      ],
      { speaker: 'them' }
    )
    expect(out.inserted).toBe(1)
    expect(out.lines.filter((l) => l.speaker === 'them').map((l) => l.text)).toEqual([
      'We should ship the fix today.',
      'we will review the budget on monday'
    ])
    expect(out.lines.filter((l) => l.speaker === 'you').map((l) => l.text)).toEqual([
      'Please send the revised plan tomorrow.'
    ])
  })

  it('still inserts that stitched tail when the other channel is older than four seconds', () => {
    const you = line(1_000, 'Please send the revised plan tomorrow.', { speaker: 'you' })
    const out = mergeCarefulWindows(
      [you],
      [
        { startMs: 40_000, endMs: 44_000, text: 'We should ship the fix today.' },
        { startMs: 44_000, endMs: 50_000, text: 'ship the fix today please send the revised plan tomorrow' }
      ],
      { speaker: 'them' }
    )
    expect(out.inserted).toBe(2)
    expect(out.lines.map((l) => l.text)).toEqual([
      'Please send the revised plan tomorrow.',
      'We should ship the fix today.',
      'please send the revised plan tomorrow'
    ])
  })

  it('still omits an exact echo when a later window continues that sentence', () => {
    const them = line(5_000, 'Please send the notes today.')
    const you = line(6_000, 'Please send the revised plan tomorrow.', { speaker: 'you' })
    const out = mergeCarefulWindows(
      [them, you],
      [
        { startMs: 1_000, endMs: 5_000, text: 'Please send the notes today.' },
        { startMs: 5_000, endMs: 9_000, text: 'Please send the revised plan tomorrow.' },
        {
          startMs: 9_000,
          endMs: 14_000,
          text: 'the revised plan tomorrow we will review the budget on monday'
        }
      ],
      { speaker: 'them' }
    )
    expect(out.lines.filter((l) => l.speaker === 'them').map((l) => l.text)).toEqual([
      'Please send the notes today.',
      'the revised plan tomorrow we will review the budget on monday'
    ])
    expect(out.lines.filter((l) => l.speaker === 'you').map((l) => l.text)).toEqual([
      'Please send the revised plan tomorrow.'
    ])
  })

  it('drops a blank stitched window and a window whose end is not after its start', () => {
    const them = line(5_000, 'We should ship the fix today.')
    const out = mergeCarefulWindows(
      [them],
      [
        { startMs: 1_000, endMs: 5_000, text: 'We should ship the fix today.' },
        { startMs: 5_000, endMs: 9_000, text: 'ship the fix today' },
        { startMs: 9_000, endMs: 9_000, text: 'a zero length window stays out' },
        { startMs: 12_000, endMs: 8_000, text: 'a backwards window stays out' }
      ],
      { speaker: 'them' }
    )
    expect(out.inserted).toBe(0)
    expect(out.lines.map((l) => l.text)).toEqual(['We should ship the fix today.'])
  })
})

describe('mergeCarefulWindows when live lines were written late', () => {
  const sentences = [
    'we will ship the report on friday morning',
    'the budget is forty thousand dollars this quarter',
    'please send the contract to the legal team',
    'the migration starts after the audit is closed',
    'our next review is planned for early april'
  ]
  const windows: CarefulWindow[] = sentences.map((text, i) => ({
    startMs: 100_000 + i * 20_000,
    endMs: 110_000 + i * 20_000,
    text: `${text}.`
  }))

  it.each([10_000, 12_000, 30_000])('replaces instead of adding a second copy when lines are %i ms late', (lag) => {
    const lines = sentences.map((text, i) => line(windows[i].endMs + lag, text))
    const out = mergeCarefulWindows(lines, windows, { speaker: 'them' })
    expect(out.inserted).toBe(0)
    expect(out.lines.map((l) => l.text)).toEqual(windows.map((w) => w.text))
    expect(out.lines.map((l) => l.t)).toEqual(lines.map((l) => l.t))
  })

  it('handles a backlog that grows to minutes', () => {
    const lines = sentences.map((text, i) => line(windows[i].endMs + i * 120_000, text))
    const out = mergeCarefulWindows(lines, windows, { speaker: 'them' })
    expect(out.inserted).toBe(0)
    expect(out.lines.map((l) => l.text)).toEqual(windows.map((w) => w.text))
  })

  it('does not repeat words when live lines and careful windows are cut at different places', () => {
    const lines = [
      line(130_000, 'we will ship the report'),
      line(131_000, 'on friday morning the budget is'),
      line(132_000, 'forty thousand dollars this quarter')
    ]
    const out = mergeCarefulWindows(lines, windows.slice(0, 2), { speaker: 'them' })
    const words = out.lines.map((l) => l.text).join(' ').toLowerCase().replace(/\./g, '').split(' ')
    expect(words).toEqual(`${sentences[0]} ${sentences[1]}`.split(' '))
  })

  it('still adds a sentence the live pass lost, in its place, with times that never go back', () => {
    const lines = [0, 2].map((i) => line(windows[i].endMs + 30_000, sentences[i]))
    const out = mergeCarefulWindows(lines, windows.slice(0, 3), { speaker: 'them' })
    expect(out.inserted).toBe(1)
    expect(out.lines.map((l) => l.text)).toEqual(windows.slice(0, 3).map((w) => w.text))
    const times = out.lines.map((l) => l.t)
    expect([...times].sort((a, b) => a - b)).toEqual(times)
  })

  it('does not add a late copy of the other side of the call', () => {
    const you = line(windows[0].endMs + 30_000, sentences[0], { speaker: 'you' })
    const out = mergeCarefulWindows([you], [windows[0]], { speaker: 'them' })
    expect(out.lines).toEqual([you])
  })
})
