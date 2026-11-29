import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { compileTermCorrector } from './asr-term-corrector'
import { FIRST_PARTIAL_MS } from './asr-latency'
import { readModuleSource } from '../test-helpers/module-source'
import {
  finishTranscriptLine,
  inverseNormalize,
  isLoopbackBleed,
  mergePartialFinal,
  polishCommittedLine,
  polishSavedLine,
  stitchBoundary,
  transcriptWordErrorRate
} from './transcript-quality'

const FIXTURES = JSON.parse(readFileSync(join(__dirname, '../../scripts/qa/asr-fixtures/manifest.json'), 'utf8')) as {
  clips: Array<{ id: string; expected: string }>
}

function wer(reference: string, hypothesis: string): number {
  return transcriptWordErrorRate(reference, hypothesis)
}

describe('golden fixture text stays a perfect transcript', () => {
  it('leaves every published fixture unchanged and at WER 0', () => {
    for (const clip of FIXTURES.clips) {
      const out = finishTranscriptLine(
        clip.expected,
        { partial: '', boundary: '', other: '' },
        { partial: false, speaker: 'them', addTerminal: true }
      )
      expect(out, clip.id).toBe(clip.expected)
      expect(wer(clip.expected, out), clip.id).toBe(0)
    }
  })

  it('a second pass does not add another period or change casing', () => {
    const once = finishTranscriptLine(
      'please confirm the budget is three point five million euros by friday',
      { partial: '', boundary: '', other: '' },
      { partial: false, speaker: 'you', addTerminal: true }
    )
    const twice = finishTranscriptLine(
      once,
      { partial: '', boundary: '', other: '' },
      {
        partial: false,
        speaker: 'you',
        addTerminal: true
      }
    )
    expect(once).toBe('Please confirm the budget is three point five million euros by Friday.')
    expect(twice).toBe(once)
    expect(wer(FIXTURES.clips[0].expected, once)).toBe(0)
    const lowered = 'please confirm the budget is three point five million euros by friday'
    expect(wer(FIXTURES.clips[0].expected, lowered)).toBe(0)
  })
})

describe('partial to final and window boundaries', () => {
  it('keeps a final that already contains the partial in order', () => {
    expect(mergePartialFinal('What is the roadmap?', 'What is the roadmap for Europe?')).toBe(
      'What is the roadmap for Europe?'
    )
  })

  it('puts back a prefix the final dropped, without duplicating the overlap', () => {
    const merged = mergePartialFinal(
      'Please confirm the budget is',
      'budget is three point five million euros by Friday.'
    )
    expect(merged).toBe('Please confirm the budget is three point five million euros by Friday.')
    expect(wer(FIXTURES.clips[0].expected, merged)).toBe(0)
    expect(wer(FIXTURES.clips[0].expected, 'budget is three point five million euros by Friday.')).toBeGreaterThan(0)
  })

  it('keeps the earlier word order when the next window reorders the overlap', () => {
    const stitched = stitchBoundary('Please confirm the budget is three point', 'point three five million euros')
    expect(stitched.continuation).toBe(true)
    expect(stitched.text).toBe('five million euros')
  })

  it('does not eat a short function word that merely starts the next sentence', () => {
    const stitched = stitchBoundary('send the', 'the report tomorrow')
    expect(stitched.continuation).toBe(false)
    expect(stitched.text).toBe('the report tomorrow')
  })

  it('drops a window that repeats the previous line and nothing else', () => {
    expect(stitchBoundary('Please confirm the budget is three.', 'three').text).toBe('')
  })

  it('keeps the final word order when the partial only reorders that opening', () => {
    expect(mergePartialFinal('point three', 'three point five million euros')).toBe('three point five million euros')
  })

  it('does not leave the overlapped word punctuation on the next window', () => {
    const stitched = stitchBoundary('budget is three.', 'three. Point five million euros today.')
    expect(stitched.text).toBe('Point five million euros today.')
  })

  it('does not close a partial caption, and does not punctuate a five-word line', () => {
    const partial = finishTranscriptLine(
      'please confirm the budget is three',
      { partial: '', boundary: '', other: '' },
      {
        partial: true,
        speaker: 'you',
        addTerminal: true
      }
    )
    expect(partial).toBe('Please confirm the budget is three')
    const short = finishTranscriptLine(
      'send the revised plan tomorrow',
      { partial: '', boundary: '', other: '' },
      {
        partial: false,
        speaker: 'you',
        addTerminal: true
      }
    )
    expect(short).toBe('send the revised plan tomorrow')
  })

  it('empty, whitespace and punctuation-only input stay empty of invented words', () => {
    expect(
      finishTranscriptLine(
        '',
        { partial: '', boundary: '', other: '' },
        {
          partial: false,
          speaker: 'you',
          addTerminal: true
        }
      )
    ).toBe('')
    expect(
      finishTranscriptLine(
        '   ',
        { partial: '', boundary: '', other: '' },
        {
          partial: false,
          speaker: 'you',
          addTerminal: true
        }
      )
    ).toBe('')
    expect(
      finishTranscriptLine(
        '...',
        { partial: '', boundary: '', other: '' },
        {
          partial: false,
          speaker: 'you',
          addTerminal: true
        }
      )
    ).toBe('...')
  })

  it('a long line stays synchronous and does not grow words', () => {
    const words = Array.from({ length: 400 }, (_, i) => `word${i}`).join(' ')
    const started = Date.now()
    const out = finishTranscriptLine(
      words,
      { partial: '', boundary: '', other: '' },
      {
        partial: false,
        speaker: 'you',
        addTerminal: true
      }
    )
    expect(Date.now() - started).toBeLessThan(500)
    expect(out.split(/\s+/).length).toBe(400)
    expect(out.endsWith('.')).toBe(true)
    expect(out.startsWith('Word0')).toBe(true)
  })
})

describe('inverse text normalisation', () => {
  it('writes a spoken email and leaves a preposition alone', () => {
    expect(inverseNormalize('please mail ada at contoso dot com today')).toBe('please mail ada@contoso.com today')
    expect(inverseNormalize('look at this dot com campaign today')).toBe('look at this dot com campaign today')
    expect(inverseNormalize('at dot com')).toBe('at dot com')
  })

  it('keeps a weekday inside an email and accepts a two-part domain', () => {
    const out = finishTranscriptLine(
      'mail friday.smith at contoso dot co dot uk today please',
      { partial: '', boundary: '', other: '' },
      { partial: false, speaker: 'you', addTerminal: true }
    )
    expect(out).toBe('Mail friday.smith@contoso.co.uk today please.')
  })

  it('lowers WER against a written email and does not touch the number fixtures', () => {
    const reference = 'Please mail ada@contoso.com today.'
    const spoken = 'please mail ada at contoso dot com today'
    const polished = finishTranscriptLine(
      spoken,
      { partial: '', boundary: '', other: '' },
      {
        partial: false,
        speaker: 'you',
        addTerminal: true
      }
    )
    expect(polished).toBe(reference)
    expect(wer(reference, polished)).toBeLessThan(wer(reference, spoken))
    for (const clip of FIXTURES.clips) {
      const raw = clip.expected.toLowerCase().replace(/\.$/, '')
      const out = finishTranscriptLine(
        raw,
        { partial: '', boundary: '', other: '' },
        {
          partial: false,
          speaker: 'you',
          addTerminal: true
        }
      )
      expect(wer(clip.expected, out), clip.id).toBeLessThanOrEqual(wer(clip.expected, raw))
    }
  })

  it('closes a spaced clock and a currency symbol without rewriting spoken amounts', () => {
    const out = finishTranscriptLine(
      'the call is at 10 : 30 and the fee is $ 20 even',
      {
        partial: '',
        boundary: '',
        other: ''
      },
      { partial: false, speaker: 'you', addTerminal: true }
    )
    expect(out).toBe('The call is at 10:30 and the fee is $20 even.')
    expect(
      finishTranscriptLine(
        FIXTURES.clips[0].expected,
        { partial: '', boundary: '', other: '' },
        {
          partial: false,
          speaker: 'you',
          addTerminal: true
        }
      )
    ).toBe(FIXTURES.clips[0].expected)
  })
})

describe('echo bleed and saved polish', () => {
  it('drops a loopback line that repeats the mic and keeps a short reply', () => {
    const mic = 'Please send the revised plan tomorrow.'
    expect(isLoopbackBleed(mic, 'please send the revised plan tomorrow')).toBe(true)
    expect(isLoopbackBleed(mic, 'yes')).toBe(false)
    expect(isLoopbackBleed('', 'please send the revised plan tomorrow')).toBe(false)
    const lines = [{ speaker: 'you', text: mic, provisional: false }]
    expect(polishCommittedLine('please send the revised plan tomorrow', lines, 'them', false)).toBe('')
    const follow = polishCommittedLine('A different sentence about the roadmap today', lines, 'you', false)
    expect(follow).toBe('A different sentence about the roadmap today.')
  })

  it('applies the cached vocabulary on the saved line and does not move its words off the fixture', () => {
    const corrector = compileTermCorrector(['Marie Dupont'])
    const out = polishSavedLine('Mantue said the roadmap is ready now', corrector)
    expect(out).toBe('Mantu said the roadmap is ready now.')
    expect(polishSavedLine('', corrector)).toBe('')
    expect(polishSavedLine('thanks for watching', corrector)).toBe('')
    const numbers = polishSavedLine(FIXTURES.clips[0].expected, corrector)
    expect(numbers).toBe(FIXTURES.clips[0].expected)
    expect(wer(FIXTURES.clips[0].expected, numbers)).toBe(0)
  })
})

describe('quality pass stays off the capture clocks', () => {
  it('does not import the worklet, VAD or a dynamic import, and the first partial stays on its clock', () => {
    const src = readModuleSource(__dirname, './transcript-quality')
    expect(src.text.includes('import(')).toBe(false)
    expect(src.text.includes('process.platform')).toBe(false)
    expect(src.text.includes('vad')).toBe(false)
    expect(FIRST_PARTIAL_MS).toBe(1200)
    expect(readModuleSource(__dirname, './asr-latency').text).toContain('export const FIRST_PARTIAL_MS = 1200')
  })

  it('the live commit and the speaker cluster call the new pass', () => {
    const listen = readModuleSource(join(__dirname, '../renderer/src/lib'), './listen')
    expect(listen.text).toContain('polishCommittedLine(')
    const speaker = readModuleSource(join(__dirname, '../main'), './speaker-id')
    expect(speaker.text).toContain('stickMargin: 0.08')
  })

  it('two calls with the same input do not depend on each other', () => {
    const ctx = { partial: '', boundary: 'Please confirm the budget is three.', other: '' }
    const opts = { partial: false, speaker: 'them' as const, addTerminal: true }
    const a = finishTranscriptLine('three point five million euros by friday', ctx, opts)
    const b = finishTranscriptLine('three point five million euros by friday', ctx, opts)
    expect(a).toBe(b)
    expect(a).toBe('point five million euros by Friday.')
  })
})

describe('ordinary words survive a window boundary', () => {
  it('keeps a new sentence that only shares a trailing ordinary word', () => {
    const lines = [{ speaker: 'you', text: 'We should ship the fix today.', provisional: false }]
    expect(polishCommittedLine('today the client asked for a longer trial', lines, 'you', false)).toBe(
      'Today the client asked for a longer trial.'
    )
  })

  it('keeps a reordered ordinary pair instead of treating it as a repeated tail', () => {
    expect(stitchBoundary('We moved the meeting today', 'today meeting starts at nine sharp').text).toBe(
      'today meeting starts at nine sharp'
    )
  })

  it('still drops a reordered spoken-number tail', () => {
    expect(stitchBoundary('Please confirm the budget is three point', 'point three five million euros').text).toBe(
      'five million euros'
    )
  })

  it('drops one repeated number word and keeps an ordinary word or an exact pair', () => {
    expect(stitchBoundary('the fee is one million.', 'million').text).toBe('')
    expect(stitchBoundary('We should ship the fix today.', 'today').text).toBe('today')
    expect(stitchBoundary('Please confirm the budget.', 'budget talks start at nine sharp').text).toBe(
      'budget talks start at nine sharp'
    )
    expect(stitchBoundary('Please confirm the budget is', 'budget is three point five').text).toBe('three point five')
    expect(stitchBoundary('about three point five', 'five point three million euros today').text).toBe(
      'five point three million euros today'
    )
    expect(mergePartialFinal('ship the fix today', 'today we leave the office')).toBe('today we leave the office')
  })
})

describe('a them readback older than four seconds is kept', () => {
  const you = 'Please send the revised plan tomorrow.'

  it('keeps the same sentence when the you line is old and drops a live or unstamped echo', () => {
    const old = [{ speaker: 'you', text: you, provisional: false, t: 1_000 }]
    expect(polishCommittedLine(you, old, 'them', false)).toBe(you)
    expect(polishCommittedLine(you, old, 'them', false)).toBe(you)
    const live = [{ speaker: 'you', text: you, provisional: false, t: Date.now() }]
    expect(polishCommittedLine(you, live, 'them', false)).toBe('')
    const themSaidIt = [{ speaker: 'them', text: you, provisional: false, t: Date.now() }]
    expect(polishCommittedLine(you, themSaidIt, 'you', false)).toBe(you)
    const unstamped = [{ speaker: 'you', text: you, provisional: false }]
    expect(polishCommittedLine('please send the revised plan tomorrow', unstamped, 'them', false)).toBe('')
    const unusable = [{ speaker: 'you', text: you, provisional: false, t: Number.NaN }]
    expect(polishCommittedLine(you, unusable, 'them', false)).toBe('')
  })

  it('shares the four second window with the careful commit lag', () => {
    const careful = readModuleSource(__dirname, './careful-pass')
    const quality = readModuleSource(__dirname, './transcript-quality')
    expect(careful.text).toContain('const COMMIT_LAG_MS = 4_000')
    expect(quality.text).toContain('const ECHO_WINDOW_MS = 4_000')
  })

  it('drops an echo at four seconds and keeps one that is one millisecond older', () => {
    const now = 1_700_000_000_000
    const spy = vi.spyOn(Date, 'now').mockReturnValue(now)
    try {
      const atMark = [{ speaker: 'you', text: you, provisional: false, t: now - 4_000 }]
      expect(polishCommittedLine(you, atMark, 'them', false)).toBe('')
      const older = [{ speaker: 'you', text: you, provisional: false, t: now - 4_001 }]
      expect(polishCommittedLine(you, older, 'them', false)).toBe(you)
      const epoch = [{ speaker: 'you', text: you, provisional: false, t: 0 }]
      expect(polishCommittedLine(you, epoch, 'them', false)).toBe(you)
    } finally {
      spy.mockRestore()
    }
  })

  it('reads the timestamp on the latest committed you line, not a provisional copy', () => {
    const lines = [
      { speaker: 'you', text: 'We should ship the fix today.', provisional: false, t: Date.now() },
      { speaker: 'you', text: you, provisional: false, t: 1_000 }
    ]
    expect(polishCommittedLine(you, lines, 'them', false)).toBe(you)
    const provisional = [
      { speaker: 'you', text: you, provisional: false, t: 1_000 },
      { speaker: 'you', text: you, provisional: true, t: Date.now() }
    ]
    expect(polishCommittedLine(you, provisional, 'them', false)).toBe(you)
    const different = [{ speaker: 'you', text: you, provisional: false, t: 1_000 }]
    expect(polishCommittedLine('A different sentence about the roadmap today', different, 'them', false)).toBe(
      'A different sentence about the roadmap today.'
    )
  })
})

describe('initialisms stay one token', () => {
  const finish = (text: string): string =>
    finishTranscriptLine(
      text,
      { partial: '', boundary: '', other: '' },
      {
        partial: false,
        speaker: 'you',
        addTerminal: true
      }
    )

  it('leaves U.S. and Ph.D. intact and still spaces a sentence boundary', () => {
    expect(finish('the U.S. team will join tomorrow morning')).toBe('The U.S. team will join tomorrow morning.')
    expect(finish('the Ph.D. will present the findings tomorrow')).toBe('The Ph.D. will present the findings tomorrow.')
    expect(finish('please confirm this is done.The budget is three')).toBe(
      'Please confirm this is done. The budget is three.'
    )
    expect(finish('OK.The budget is three million euros now')).toBe('OK. The budget is three million euros now.')
    expect(finish('the U.S. team meets')).toBe('the U.S. team meets')
    expect(finish('U.S. team will join tomorrow morning please')).toBe('U.S. team will join tomorrow morning please.')
    expect(finish('U.S.')).toBe('U.S.')
    expect(finish('Ph.D.')).toBe('Ph.D.')
  })

  it('keeps several dotted initials and a second pass does not split them', () => {
    expect(finish('she earned a Ph.D. before joining the U.S. team')).toBe(
      'She earned a Ph.D. before joining the U.S. team.'
    )
    expect(finish('the I.B.M. office will open tomorrow morning')).toBe('The I.B.M. office will open tomorrow morning.')
    const once = finish('the U.S. team will join tomorrow morning')
    expect(finish(once)).toBe(once)
    expect(wer(once, 'The U. S. team will join tomorrow morning.')).toBeGreaterThan(0)
  })
})

describe('the final wins over a longer partial', () => {
  it('keeps the short final when the provisional only adds a longer tail', () => {
    const lines = [
      {
        speaker: 'you',
        text: 'Please confirm the budget is three million dollars today.',
        provisional: true,
        t: 1_000
      }
    ]
    expect(polishCommittedLine('please confirm the budget is three', lines, 'you', false)).toBe(
      'Please confirm the budget is three.'
    )
    expect(
      mergePartialFinal(
        'Please confirm the budget is three million dollars today.',
        'please confirm the budget is three'
      )
    ).toBe('please confirm the budget is three')
  })

  it('keeps the final when the provisional uses a different word and no shared tail', () => {
    const lines = [
      {
        speaker: 'you',
        text: 'Please confirm the budget is free point five million.',
        provisional: true,
        t: 1_000
      }
    ]
    expect(polishCommittedLine('please confirm the budget is three point five', lines, 'you', false)).toBe(
      'Please confirm the budget is three point five.'
    )
    expect(mergePartialFinal('alpha beta gamma delta epsilon zeta', 'one two three')).toBe('one two three')
    expect(mergePartialFinal('Please confirm the budget is three', 'three more people will join the call today')).toBe(
      'three more people will join the call today'
    )
    expect(mergePartialFinal('a longer partial with extra words today', '')).toBe(
      'a longer partial with extra words today'
    )
  })

  it('still restores an opening the final dropped', () => {
    expect(
      mergePartialFinal('Please confirm the budget is', 'budget is three point five million euros by Friday.')
    ).toBe('Please confirm the budget is three point five million euros by Friday.')
    expect(mergePartialFinal('Please confirm the budget is three', 'three point five million euros by Friday.')).toBe(
      'Please confirm the budget is three point five million euros by Friday.'
    )
  })
})

describe('a new sentence that starts with point or three keeps that word', () => {
  it('keeps point when the neighbors are ordinary words', () => {
    expect(stitchBoundary('That is a good point.', 'point taken we should revisit the plan').text).toBe(
      'point taken we should revisit the plan'
    )
    const lines = [{ speaker: 'you', text: 'That is a good point.', provisional: false }]
    expect(polishCommittedLine('point taken we should revisit the plan', lines, 'you', false)).toBe(
      'Point taken we should revisit the plan.'
    )
  })

  it('keeps three when the neighbors are ordinary words', () => {
    expect(stitchBoundary('We need three.', 'three more people will join the call today').text).toBe(
      'three more people will join the call today'
    )
    const lines = [{ speaker: 'you', text: 'We need three.', provisional: false }]
    expect(polishCommittedLine('three more people will join the call today', lines, 'you', false)).toBe(
      'Three more people will join the call today.'
    )
  })

  it('keeps million when it starts a new sentence', () => {
    expect(stitchBoundary('That was the whole million.', 'million reasons to wait until tomorrow').text).toBe(
      'million reasons to wait until tomorrow'
    )
  })

  it('still drops a number word that is the whole next window or sits beside a number', () => {
    expect(stitchBoundary('Please confirm the budget is three.', 'three').text).toBe('')
    expect(stitchBoundary('Please confirm the budget is three point', 'point five million euros by Friday.').text).toBe(
      'five million euros by Friday.'
    )
    expect(
      stitchBoundary('Please confirm the budget is three.', 'three point five million euros by Friday.').text
    ).toBe('point five million euros by Friday.')
    expect(stitchBoundary('the slide shows 3 point', 'point 5 million euros by Friday.').text).toBe(
      '5 million euros by Friday.'
    )
    expect(stitchBoundary('the fee is five point', 'point taken from the reserve today').text).toBe(
      'taken from the reserve today'
    )
    expect(stitchBoundary('count is zero point', 'point more than the budget today').text).toBe(
      'more than the budget today'
    )
    expect(stitchBoundary('we need two point', 'point more than the budget today').text).toBe(
      'more than the budget today'
    )
    expect(stitchBoundary('total is 20 point', 'point more than the budget today').text).toBe(
      'more than the budget today'
    )
    expect(stitchBoundary('we have one.', 'one more person joins the call today').text).toBe(
      'one more person joins the call today'
    )
    expect(stitchBoundary('about three five', 'five three million euros by Friday').text).toBe(
      'five three million euros by Friday'
    )
  })
})

describe('a spoken decimal is not an email', () => {
  it('leaves at three dot five and at three dot com as words', () => {
    expect(inverseNormalize('we arrive at three dot five million euros today')).toBe(
      'we arrive at three dot five million euros today'
    )
    expect(inverseNormalize('we arrive at three dot com today please')).toBe('we arrive at three dot com today please')
    const spoken = finishTranscriptLine(
      'we arrive at three dot five million euros today',
      { partial: '', boundary: '', other: '' },
      { partial: false, speaker: 'you', addTerminal: true }
    )
    expect(spoken).toBe('We arrive at three dot five million euros today.')
    expect(spoken.includes('@')).toBe(false)
    const saved = polishSavedLine(
      'we arrive at three dot five million euros today',
      compileTermCorrector(['Marie Dupont'])
    )
    expect(saved).toBe('We arrive at three dot five million euros today.')
  })

  it('does not join a number host, an unknown suffix, or a suffix outside the list', () => {
    expect(inverseNormalize('pay the fee at five dot com today please')).toBe(
      'pay the fee at five dot com today please'
    )
    expect(inverseNormalize('mail ada at contoso dot xyz today')).toBe('mail ada at contoso dot xyz today')
    expect(inverseNormalize('mail ada at three dot co dot uk today')).toBe('mail ada at three dot co dot uk today')
    expect(inverseNormalize('mail ada at contoso dot com dot br today')).toBe(
      'mail ada at contoso dot com dot br today'
    )
    expect(inverseNormalize('see the note at point dot com today please')).toBe(
      'see the note at point dot com today please'
    )
    for (const word of ['zero', 'one', 'two', 'four', 'five', 'six', 'nine', 'ten', 'eight', 'million']) {
      expect(inverseNormalize(`mail ada at ${word} dot com today`)).toBe(`mail ada at ${word} dot com today`)
    }
    expect(inverseNormalize('mail ada at Five dot com today')).toBe('mail ada at Five dot com today')
    expect(inverseNormalize('mail ada at contoso dot com then we arrive at three dot five')).toBe(
      'mail ada@contoso.com then we arrive at three dot five'
    )
  })

  it('still writes a real address, including a two-part suffix', () => {
    expect(inverseNormalize('ada at contoso dot com')).toBe('ada@contoso.com')
    expect(inverseNormalize('friday.smith at contoso dot co dot uk')).toBe('friday.smith@contoso.co.uk')
    expect(inverseNormalize('Ada at Contoso dot COM')).toBe('Ada@Contoso.com')
    const suffixes = [
      'com',
      'org',
      'net',
      'edu',
      'gov',
      'io',
      'co',
      'uk',
      'fr',
      'de',
      'app',
      'dev',
      'ai',
      'ca',
      'eu',
      'info',
      'biz',
      'me',
      'tv',
      'cloud'
    ]
    for (const suffix of suffixes) {
      expect(inverseNormalize(`ada at contoso dot ${suffix}`)).toBe(`ada@contoso.${suffix}`)
    }
    expect(inverseNormalize('ada at contoso dot company')).toBe('ada at contoso dot company')
    expect(inverseNormalize('')).toBe('')
    expect(inverseNormalize('at dot')).toBe('at dot')
  })
})
