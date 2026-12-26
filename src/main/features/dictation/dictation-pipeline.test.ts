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
      name: 'french gains a space before a missing question mark',
      language: 'fr',
      raw: 'tu viens?',
      clean: 'Tu viens ?'
    },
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
    { name: 'th no trailing space', language: 'th', raw: 'ขอบคุณ ครับ  ', clean: 'ขอบคุณครับ' },
    {
      name: 'french spacing skips a url, an email, a time and a path',
      language: 'fr',
      raw: 'voir https://x et mailto:ada@example.com a 10h:30 dans C:\\dossier\\bilan.txt',
      clean: 'Voir https://x et mailto:ada@example.com a 10h:30 dans C:\\dossier\\bilan.txt'
    },
    {
      name: 'french question mark stays outside a url',
      language: 'fr',
      raw: 'tu as vu https://x?',
      clean: 'Tu as vu https://x ?'
    },
    {
      name: 'french question mark stays outside an email',
      language: 'fr',
      raw: "c'est ada@example.com?",
      clean: "C'est ada@example.com ?"
    },
    {
      name: 'french spacing skips a forward-slash path',
      language: 'fr',
      raw: 'ouvre C:/dossier/bilan.txt',
      clean: 'Ouvre C:/dossier/bilan.txt'
    },
    {
      name: 'french spacing skips a UNC path',
      language: 'fr',
      raw: 'voir \\\\files\\share:note',
      clean: 'Voir \\\\files\\share:note'
    },
    {
      name: 'french spacing skips a url userinfo colon and a query',
      language: 'fr',
      raw: 'voir https://user:pass@example.com/a?b=1 et file:///tmp/note.txt',
      clean: 'Voir https://user:pass@example.com/a?b=1 et file:///tmp/note.txt'
    },
    {
      name: 'french spacing skips a host and port with no scheme',
      language: 'fr',
      raw: 'ouvre example.com:8080/notes et localhost:3000 puis note: suite',
      clean: 'Ouvre example.com:8080/notes et localhost:3000 puis note : suite'
    },
    {
      name: 'french spacing skips an uppercase host and a one-digit port',
      language: 'fr',
      raw: 'voir Example.COM:443 et example.com:1',
      clean: 'Voir Example.COM:443 et example.com:1'
    }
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

  it('writes a spoken time in the pinned language and does not rewrite a language it cannot', () => {
    const french = runDictationPipeline('rendez-vous à dix heures', { language: 'fr' })
    expect(french.kind === 'text' && french.text).toBe('Rendez-vous à 10h')
    const english = runDictationPipeline('meet at ten thirty', { language: 'en' })
    expect(english.kind === 'text' && english.text).toBe('Meet at 10:30')
    const german = runDictationPipeline('meet at ten thirty', { language: 'de' })
    expect(german.kind === 'text' && german.text).toBe('Meet at ten thirty')
    expect(cleanupDictationText('rendez-vous à 10:30', 'fr')).toBe('Rendez-vous à 10:30')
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

  it('a pinned language does not rewrite a spoken number that is in another language', () => {
    const frenchTime = runDictationPipeline('on se voit à dix heures trente', { language: 'en' })
    expect(frenchTime.kind === 'text' && frenchTime.language).toEqual({ code: 'en', source: 'override' })
    expect(frenchTime.kind === 'text' && frenchTime.text).toBe('On se voit à 10h30')
    const frenchDigits = runDictationPipeline('la réunion est à 10h30', { language: 'en' })
    expect(frenchDigits.kind === 'text' && frenchDigits.text).toBe('La réunion est à 10h30')
    const englishWords = runDictationPipeline('the meeting is at ten thirty', { language: 'fr' })
    expect(englishWords.kind === 'text' && englishWords.language.code).toBe('fr')
    expect(englishWords.kind === 'text' && englishWords.text).toBe('The meeting is at 10:30')
    const englishDigits = runDictationPipeline('the meeting is at 10:30', { language: 'fr' })
    expect(englishDigits.kind === 'text' && englishDigits.text).toBe('The meeting is at 10:30')
    const portuguese = runDictationPipeline('a reunião é às dez e meia', { language: 'en' })
    expect(portuguese.kind === 'text' && portuguese.text).toBe('A reunião é às 10h30')
    const url = runDictationPipeline('voir https://x maintenant?', { language: 'fr' })
    expect(url.kind === 'text' && url.text).toBe('Voir https://x maintenant ?')
    const spanish = runDictationPipeline('nos vemos a las diez y media', { language: 'en' })
    expect(spanish.kind === 'text' && spanish.text).toBe('Nos vemos a las 10:30')
    const percent = runDictationPipeline("c'est 50 pour cent", { language: 'en' })
    expect(percent.kind === 'text' && percent.text).toBe("C'est 50 %")
    // No stopwords and no number words: the digit form itself is the other language.
    const bareFrench = runDictationPipeline('ok 10h30', { language: 'en' })
    expect(bareFrench.kind === 'text' && bareFrench.text).toBe('Ok 10h30')
    const spacedFrench = runDictationPipeline('ok 10 h 30', { language: 'en' })
    expect(spacedFrench.kind === 'text' && spacedFrench.text).toBe('Ok 10 h 30')
    const bareEnglish = runDictationPipeline('ok 10:30', { language: 'fr' })
    expect(bareEnglish.kind === 'text' && bareEnglish.text).toBe('Ok 10:30')
    const bareSpanish = runDictationPipeline('ok 10h30', { language: 'es' })
    expect(bareSpanish.kind === 'text' && bareSpanish.text).toBe('Ok 10h30')
    const barePortuguese = runDictationPipeline('ok 10:30', { language: 'pt' })
    expect(barePortuguese.kind === 'text' && barePortuguese.text).toBe('Ok 10:30')
    // Enough evidence still rewrites, including the pin's own digit form.
    const englishHeard = runDictationPipeline('the window is 10h30 to noon', { language: 'en' })
    expect(englishHeard.kind === 'text' && englishHeard.text).toBe('The window is 10:30 to noon')
    const frenchHeard = runDictationPipeline('la réunion est à 10:30', { language: 'fr' })
    expect(frenchHeard.kind === 'text' && frenchHeard.text).toBe('La réunion est à 10h30')
  })

  it('cleans four hundred short lines inside one second', () => {
    const line = 'meet at ten thirty tomorrow and send the note'
    const start = performance.now()
    for (let i = 0; i < 400; i++) runDictationPipeline(line, { language: 'en' })
    const ms = performance.now() - start
    console.log(`dictation pipeline 400x ${ms.toFixed(1)} ms`)
    expect(ms).toBeLessThan(1_000)
  })

  it('detects the scripts', () => {
    expect(detectLanguage('今天天气很好')).toBe('zh')
    expect(detectLanguage('今日は天気です')).toBe('ja')
    expect(detectLanguage('วันนี้อากาศดี')).toBe('th')
    expect(detectLanguage('the plan is not ready and we will not ship')).toBe('en')
    expect(detectLanguage('12345')).toBe('und')
  })

  it('applies domain vocab boosting and custom spoken rules while keeping raw revision intact', () => {
    const raw = 'um review am aris ex com med pic for q four and five kilometers'
    const result = runDictationPipeline(raw, {
      language: 'en',
      vocabularyTerms: ['Amaris', 'ExCom', 'MEDDPICC'],
      brainEntities: ['Mantu Group'],
      customSpokenRules: [{ id: 'q4', spoken: 'q four', written: 'Q4', enabled: true }]
    })
    expect(result.kind).toBe('text')
    if (result.kind !== 'text') return
    expect(result.text).toBe('Review Amaris ExCom MEDDPICC for Q4 and 5 km')
    expect(result.revisions.raw).toBe(raw)
  })
})
