import { describe, expect, it } from 'vitest'
import { cleanupDictationText, verifyNoInvention } from './dictation-cleanup'
import { stripRecognizerMarkers } from './dictation-gate'
import { detectLanguage, resolveLanguage } from './dictation-language'
import { runDictationPipeline } from './dictation-pipeline'
import { contentUnits, stripFillerUnits } from './dictation-script'

const clean = (raw: string, language = 'und'): string => cleanupDictationText(raw, language)

describe('dictation cleanup (G25): no invention', () => {
  const FIXTURES: Array<{ name: string; language: string; raw: string; clean: string }> = [
    {
      name: 'filler and spacing',
      language: 'en',
      raw: 'um  i think , uh we should go',
      clean: 'I think, we should go'
    },
    { name: 'negation survives', language: 'en', raw: 'we do not ship friday', clean: 'We do not ship friday' },
    {
      name: 'hedge survives',
      language: 'en',
      raw: 'maybe i am not sure about it',
      clean: 'Maybe I am not sure about it'
    },
    {
      name: 'names keep their case',
      language: 'en',
      raw: 'ask McDonald and iPhone support',
      clean: 'Ask McDonald and iPhone support'
    },
    {
      name: 'a word that contains a filler stays',
      language: 'en',
      raw: 'the umbrella is her hummus',
      clean: 'The umbrella is her hummus'
    },
    { name: 'space before punctuation', language: 'en', raw: 'hello , world !', clean: 'Hello, world!' },
    {
      name: 'numbers keep separators',
      language: 'en',
      raw: 'it costs 1,200.50 dollars',
      clean: 'It costs 1,200.50 dollars'
    },
    { name: 'french keeps its spacing before a question mark', language: 'fr', raw: 'tu viens ?', clean: 'Tu viens ?' },
    {
      name: 'ja joins word spaces',
      language: 'ja',
      raw: '私は 田中 さん に 会いました',
      clean: '私は田中さんに会いました'
    },
    { name: 'ja filler comma', language: 'ja', raw: 'えっと、明日は行きません', clean: '明日は行きません' },
    { name: 'ja latin word set off', language: 'ja', raw: 'これはiPhoneです', clean: 'これは iPhone です' },
    {
      name: 'ja ascii punctuation',
      language: 'ja',
      raw: '今日は晴れです, 明日は雨です.',
      clean: '今日は晴れです、明日は雨です。'
    },
    { name: 'zh filler and spaces', language: 'zh', raw: '呃 我 不 知道 他 是不是 来', clean: '我不知道他是不是来' },
    { name: 'zh digit set off', language: 'zh', raw: '会议在3点开始', clean: '会议在 3 点开始' },
    { name: 'zh ascii punctuation', language: 'zh', raw: '今天晴天, 明天下雨.', clean: '今天晴天，明天下雨。' },
    { name: 'zh no trailing space', language: 'zh', raw: '我 不 知道 ', clean: '我不知道' },
    { name: 'th filler and spaces', language: 'th', raw: 'เอ่อ ฉัน ไม่ รู้ ว่า เขา มา', clean: 'ฉันไม่รู้ว่าเขามา' },
    { name: 'th latin word set off', language: 'th', raw: 'ฉันใช้iPhoneทุกวัน', clean: 'ฉันใช้ iPhone ทุกวัน' },
    { name: 'th no trailing space', language: 'th', raw: 'ขอบคุณ ครับ  ', clean: 'ขอบคุณครับ' }
  ]
  it.each(FIXTURES)('$name', ({ raw, language, clean: expected }) => {
    const out = clean(raw, language)
    expect(out).toBe(expected)
    expect(verifyNoInvention(raw, out)).toBe(true)
  })

  it('is idempotent', () => {
    for (const { raw, language } of FIXTURES) {
      const once = clean(raw, language)
      expect(clean(once, language)).toBe(once)
    }
  })

  it('never introduces a content unit: seeded random fixtures compare unit for unit', () => {
    let seed = 20261025
    const next = (n: number): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return seed % n
    }
    const pieces = [
      'um',
      'uh',
      'not',
      'never',
      'John',
      'mcdonald',
      'i',
      '42',
      '3.5',
      ',',
      '.',
      '?',
      'ok',
      '谢谢',
      '不',
      'えっと',
      'ไม่',
      'iPhone',
      "don't",
      'no'
    ]
    for (let round = 0; round < 300; round++) {
      const raw = Array.from({ length: 1 + next(9) }, () => pieces[next(pieces.length)]).join(next(2) ? ' ' : '  ')
      for (const language of ['en', 'zh', 'ja', 'th', 'und']) {
        const out = cleanupDictationText(raw, language)
        const spoken = stripFillerUnits(contentUnits(raw)).map((u) => u.toLowerCase())
        const written = stripFillerUnits(contentUnits(out)).map((u) => u.toLowerCase())
        // Cleanup either keeps the units, or the pipeline's invariant check rejects the text.
        if (verifyNoInvention(raw, out)) expect(written).toEqual(spoken)
        const piped = runDictationPipeline(raw, { language })
        if (piped.kind === 'text') {
          expect(stripFillerUnits(contentUnits(piped.text)).map((u) => u.toLowerCase())).toEqual(
            stripFillerUnits(contentUnits(stripRecognizerMarkers(raw))).map((u) => u.toLowerCase())
          )
        }
      }
    }
  })

  it('rejects added, dropped, swapped or re-cased words', () => {
    expect(verifyNoInvention('we do not ship', 'We do ship')).toBe(false)
    expect(verifyNoInvention('we ship', 'We definitely ship')).toBe(false)
    expect(verifyNoInvention('ask John', 'Ask john')).toBe(false)
    expect(verifyNoInvention('pay 15', 'Pay 50')).toBe(false)
    expect(verifyNoInvention('我 不 知道', '我知道')).toBe(false)
  })
})

describe('dictation pipeline (G25)', () => {
  it('keeps the raw and the corrected revision side by side', () => {
    const result = runDictationPipeline('um  hello ,  world')
    expect(result.kind).toBe('text')
    if (result.kind !== 'text') return
    expect(result.revisions).toEqual({ raw: 'um  hello ,  world', corrected: 'Hello, world' })
    expect(result.text).toBe('Hello, world')
  })

  it.each([
    '',
    '   ',
    '[BLANK_AUDIO]',
    '<|nospeech|>',
    ' [blank_audio]\n<|endoftext|> '
  ])('silence gate and wrapper rejection drop %j', (raw) => {
    expect(runDictationPipeline(raw).kind).toBe('dropped')
  })

  it.each([
    '.',
    '...',
    '?!',
    ' , ',
    'um',
    'uh, um',
    'えっと',
    'เอ่อ',
    '呃'
  ])('a near-empty capture %j inserts nothing', (raw) => {
    expect(runDictationPipeline(raw)).toEqual({ kind: 'dropped', reason: 'silence' })
  })

  it('removes a recognizer marker from the middle of speech and keeps the speech', () => {
    const result = runDictationPipeline('hello [BLANK_AUDIO] world <|nospeech|>')
    expect(result.kind === 'text' && result.text).toBe('Hello world')
    expect(result.kind === 'text' && result.revisions.raw).toBe('hello [BLANK_AUDIO] world <|nospeech|>')
  })

  it('does not discard ordinary phrases', () => {
    for (const phrase of [
      'Thank you for watching',
      'please subscribe',
      '123?!',
      '谢谢观看',
      'ขอบคุณที่รับชม',
      '(music) is nice',
      'ok'
    ]) {
      expect(runDictationPipeline(phrase).kind, phrase).toBe('text')
    }
  })

  it('a pinned language wins over detection', () => {
    const french = 'je ne suis pas sûr que ce soit une bonne idée pour nous'
    expect(detectLanguage(french)).toBe('fr')
    expect(resolveLanguage(french, 'auto')).toEqual({ code: 'fr', source: 'detected' })
    expect(resolveLanguage(french, 'en')).toEqual({ code: 'en', source: 'override' })
    expect(resolveLanguage(french, 'pt-BR')).toEqual({ code: 'pt', source: 'override' })
    expect(resolveLanguage(french, 'not a tag!')).toEqual({ code: 'fr', source: 'detected' })
    const said = 'we said i am here'
    const pinned = runDictationPipeline(said, { language: 'fr' })
    expect(pinned.kind === 'text' && pinned.language.source).toBe('override')
    // The English-only pronoun rule follows the pinned language, not the detected one.
    expect(pinned.kind === 'text' && pinned.text).toBe('We said i am here')
    const english = runDictationPipeline(said, { language: 'en' })
    expect(english.kind === 'text' && english.text).toBe('We said I am here')
  })

  it('detects the scripts', () => {
    expect(detectLanguage('今天天气很好')).toBe('zh')
    expect(detectLanguage('今日は天気です')).toBe('ja')
    expect(detectLanguage('วันนี้อากาศดี')).toBe('th')
    expect(detectLanguage('the plan is not ready and we will not ship')).toBe('en')
    expect(detectLanguage('12345')).toBe('und')
  })
})
