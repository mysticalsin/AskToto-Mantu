import { describe, expect, it } from 'vitest'
import {
  LIBRARY_COPY,
  myWordsEmpty,
  historyLead,
  historyNotice,
  historyWhen,
  pasteAppsFromText,
  pasteAppsToText,
  validateWordInput
} from './dictation-library-model'

describe('My words empty line', () => {
  it('does not claim misspellings when no microphone is connected', () => {
    expect(myWordsEmpty(true)).toBe('No words yet. Add names or terms for when a microphone is connected.')
    expect(myWordsEmpty(true)).not.toMatch(/gets wrong/)
    expect(myWordsEmpty(false)).toBe(LIBRARY_COPY.wordsEmpty)
  })
})

describe('My words input', () => {
  it('accepts a word or short phrase, trimmed', () => {
    expect(validateWordInput('  Métis  ')).toEqual({ ok: true, preferred: 'Métis' })
    expect(validateWordInput('Acme   Corp')).toEqual({ ok: true, preferred: 'Acme Corp' })
  })

  it('says what is wrong in plain words', () => {
    expect(validateWordInput('   ')).toEqual({ ok: false, message: LIBRARY_COPY.wordEmpty })
    expect(validateWordInput('x'.repeat(65))).toEqual({ ok: false, message: LIBRARY_COPY.wordTooLong })
    expect(validateWordInput('line\nbreak')).toEqual({ ok: false, message: LIBRARY_COPY.wordInvalid })
  })
})

describe('History notice', () => {
  it('explains the opt-in when remembering is off and nothing is kept', () => {
    expect(historyNotice({ remember: false, status: 'ok', count: 0 })).toBe(LIBRARY_COPY.historyOff)
  })

  it('does not ask you to turn history on when no microphone can dictate', () => {
    expect(historyNotice({ remember: false, status: 'ok', count: 0, noMic: true })).toBe('Nothing is kept now.')
    expect(historyNotice({ remember: false, status: 'ok', count: 0, noMic: true })).not.toMatch(/Turn on/)
    expect(historyLead({ noMic: true, status: 'ok', count: 0 })).toBe('Nothing is kept now.')
    expect(historyLead({ noMic: true, status: 'ok', count: 0 })).not.toMatch(/typed/)
  })

  it('keeps the typed-history line when earlier entries are still listed', () => {
    expect(historyLead({ noMic: true, status: 'ok', count: 2 })).toBe(LIBRARY_COPY.historyDesc)
    expect(historyLead({ noMic: false, status: 'ok', count: 0 })).toBe(LIBRARY_COPY.historyDesc)
  })

  it('still lists old entries when remembering was turned off, with the off hint', () => {
    expect(historyNotice({ remember: false, status: 'ok', count: 3 })).toBe(LIBRARY_COPY.historyOffKept)
  })

  it('says it is empty, or unavailable, or nothing when there are entries', () => {
    expect(historyNotice({ remember: true, status: 'ok', count: 0 })).toBe(LIBRARY_COPY.historyEmpty)
    expect(historyNotice({ remember: true, status: 'unavailable', count: 0 })).toBe(LIBRARY_COPY.historyUnavailable)
    expect(historyNotice({ remember: true, status: 'ok', count: 2 })).toBeNull()
  })
})

describe('History time', () => {
  const now = Date.UTC(2026, 10, 25, 12, 0, 0)
  it('reads naturally', () => {
    expect(historyWhen(now - 10_000, now)).toBe('Just now')
    expect(historyWhen(now - 5 * 60_000, now)).toBe('5 min ago')
    expect(historyWhen(now - 3 * 3_600_000, now)).toBe('3 h ago')
    expect(historyWhen(now - 3 * 86_400_000, now, 'en-US', 'UTC')).toBe('Nov 22')
  })
})

describe('Paste rule list', () => {
  it('parses commas and lines into a clean list and writes it back', () => {
    expect(pasteAppsFromText('Word, Terminal\nexcel,  word')).toEqual(['Word', 'Terminal', 'excel'])
    expect(pasteAppsToText(['Word', 'Terminal'])).toBe('Word, Terminal')
    expect(pasteAppsFromText('')).toEqual([])
  })

  it('no copy uses a dash as punctuation', () => {
    for (const value of Object.values(LIBRARY_COPY)) {
      if (typeof value === 'string') expect(value).not.toMatch(/[–—]/)
    }
  })
})
