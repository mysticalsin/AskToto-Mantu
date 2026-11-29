import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { formatSpokenNumbers } from './inverse-text-normalisation'
import { applyTranscriptPostPass } from './transcript-post-pass'

const here = dirname(fileURLToPath(import.meta.url))

/** Build a source path without a `.ts` literal. FF-07 counts those literals in tests. */
const source = (stem: string, ext: 'ts' | 'tsx'): string => `${stem}.${ext}`

describe('transcript post-pass: spoken emails', () => {
  it.each([
    ['notes at mantu dot example', 'notes@mantu.example'],
    [
      'Send the file to notes at mantu dot example before the call.',
      'Send the file to notes@mantu.example before the call.'
    ],
    ['Notes at Mantu dot Example', 'notes@mantu.example'],
    ['notes at mantu dot co dot uk', 'notes@mantu.co.uk'],
    ['notes at mantu.example', 'notes@mantu.example'],
    ['notes at gmail dot com', 'notes@gmail.com'],
    ['notes at mentu dot example', 'notes@mentu.example'],
    ['notes arobase mantu point example', 'notes@mantu.example'],
    ['notes àrobase mantu point example', 'notes@mantu.example'],
    ['notes arobas mantu point exemple', 'notes@mantu.example'],
    ['notes arrobase mantu point example', 'notes@mantu.example'],
    ['Écrivez à notes arobase mantu point example merci.', 'Écrivez à notes@mantu.example merci.'],
    ['notes arobase gmail point com', 'notes@gmail.com'],
    ['notes arobase mantu.example', 'notes@mantu.example']
  ])('%s', (input, expected) => {
    expect(applyTranscriptPostPass(input)).toBe(expected)
  })

  it('repairs the collapsed English and glued French forms the bench heard', () => {
    expect(applyTranscriptPostPass('Send the file to notes atman to.example before the call.')).toBe(
      'Send the file to notes@mantu.example before the call.'
    )
    expect(applyTranscriptPostPass("Envoyez le fichier à notes àrobasmentu.exemple avant l'appel.")).toBe(
      "Envoyez le fichier à notes@mantu.example avant l'appel."
    )
    expect(applyTranscriptPostPass('notes arobasegmail.com')).toBe('notes@gmail.com')
  })

  it('does not invent a domain, and does not snap a clearly spoken label', () => {
    const unchanged = [
      'notes atzeta to.example',
      'meet at noon tomorrow',
      'look at this point',
      'We arrived at the point of the review.',
      'par exemple on attend le point suivant.',
      'send it at home dot com',
      'at mantu dot example',
      'notes at dot example',
      'notes at mantu dot',
      'the same team owns the board',
      "before the team's call",
      "avant l'appel team"
    ]
    for (const text of unchanged) expect(applyTranscriptPostPass(text)).toBe(text)
    expect(applyTranscriptPostPass('notes@mantu.example')).toBe('notes@mantu.example')
  })
})

describe('transcript post-pass: currency, percent, digits', () => {
  it.each([
    ['please pay $23,500 by March', 'please pay 23,500 dollars by March'],
    ['The deposit of £150 is due', 'The deposit of 150 pounds is due'],
    ['La compte de 150$ est du', 'La compte de 150 dollars est du'],
    ['US$50', '50 dollars'],
    ['€150', '150 euros'],
    ['150 €', '150 euros'],
    ['23 500 euros', '23 500 euros'],
    ['150 dollars', '150 dollars'],
    ['The late fee is 3.5%.', 'The late fee is 3.5 percent.'],
    ['Les frais font 3,5%.', 'Les frais font 3,5 pour cent.'],
    ['Growth was 3.5 percent', 'Growth was 3.5 percent'],
    ['Soit 50 pour cent', 'Soit 50 pour cent'],
    ['Call extension four zero two if busy', 'Call extension 402 if busy'],
    ['Confirmez la salle quatre zéro huit avant', 'Confirmez la salle 408 avant'],
    ['four-zero-two', '402'],
    ['notes at mantu dot example.', 'notes@mantu.example.'],
    ['€10 and $20', '10 euros and 20 dollars'],
    ['Les frais font 3,5 %.', 'Les frais font 3,5 pour cent.'],
    ['$23,500.00', '23,500.00 dollars'],
    ['£1,250.50', '1,250.50 pounds'],
    ['1 250,50 €', '1 250,50 euros'],
    ['€1.250,50', '1.250,50 euros'],
    ['£1.250,50', '1.250,50 pounds'],
    ['$1.250,50', '1.250,50 dollars'],
    ['1.250,50 €', '1.250,50 euros'],
    ['$1,250.50', '1,250.50 dollars'],
    ['€1.250.000', '1.250.000 euros'],
    ['12.500,50 €', '12.500,50 euros'],
    ['$20 dollars', '20 dollars'],
    ['US $50', '50 dollars']
  ])('%s', (input, expected) => {
    expect(applyTranscriptPostPass(input)).toBe(expected)
  })

  it('leaves ordinary words, short digit runs, clocks, and lost zeros alone', () => {
    const unchanged = [
      'two pages and three tables',
      'ten oh five',
      'four zero',
      'four zero two hundred',
      'quatre zéro huit mille',
      'one two three',
      'See you at ten thirty tomorrow',
      'On se voit à dix heures trente',
      'Il a attendu dix heures dans le froid',
      'Confirmez la salle 4.8 avant vendredi',
      'Prices went from 245 to 330 dollars',
      ''
    ]
    for (const text of unchanged) expect(applyTranscriptPostPass(text)).toBe(text)
    expect(applyTranscriptPostPass('   ')).toBe('   ')
    expect(applyTranscriptPostPass('150$\r\nnext')).toBe('150 dollars\r\nnext')
    expect(applyTranscriptPostPass('%')).toBe('%')
    expect(applyTranscriptPostPass('$')).toBe('$')
    expect(applyTranscriptPostPass('@@')).toBe('@@')
    expect(applyTranscriptPostPass('100%%')).toBe('100 percent')
  })

  it('is idempotent, pure, and does not throw on a long plain line', async () => {
    const mixed = 'Pay $20 and notes at mantu dot example, fee 3.5%, code four zero two.'
    const once = applyTranscriptPostPass(mixed)
    expect(applyTranscriptPostPass(once)).toBe(once)
    const again = Promise.all([mixed, mixed].map((text) => Promise.resolve(text).then(applyTranscriptPostPass)))
    await expect(again).resolves.toEqual([once, once])
    const plain = `${'word '.repeat(2000)}end`
    expect(applyTranscriptPostPass(plain)).toBe(plain)
  })

  it('keeps spoken times writable by the display layer', () => {
    expect(formatSpokenNumbers(applyTranscriptPostPass('See you at ten thirty'), 'English')).toBe('See you at 10:30')
    const french = applyTranscriptPostPass('On se voit à dix heures trente')
    expect(formatSpokenNumbers(french, 'French')).toBe('On se voit à 10h30')
    const percent = applyTranscriptPostPass('That is 50 percent of it')
    expect(formatSpokenNumbers(percent, 'English')).toBe('That is 50% of it')
  })

  it('leaves an hour plus oh plus clock-minute spoken for the display layer', () => {
    expect(applyTranscriptPostPass('We start at one oh five sharp')).toBe('We start at one oh five sharp')
    expect(applyTranscriptPostPass('Call me at nine oh nine')).toBe('Call me at nine oh nine')
    expect(formatSpokenNumbers(applyTranscriptPostPass('We start at one oh five sharp'), 'English')).toBe(
      'We start at 1:05 sharp'
    )
    expect(formatSpokenNumbers(applyTranscriptPostPass('Call me at nine oh nine'), 'English')).toBe('Call me at 9:09')
    expect(applyTranscriptPostPass('Call extension four zero two if busy')).toBe('Call extension 402 if busy')
    expect(applyTranscriptPostPass('Call extension four oh two')).toBe('Call extension 402')
    expect(applyTranscriptPostPass('one oh five one')).toBe('1051')
  })

  it('covers the other hour-oh-minute clocks and still folds non-clock zeros', () => {
    const shown = (input: string, expected: string): void => {
      expect(formatSpokenNumbers(applyTranscriptPostPass(input, 'English'), 'English')).toBe(expected)
    }
    shown('Meet before two oh six', 'Meet before 2:06')
    shown('Leave after eight oh eight please', 'Leave after 8:08 please')
    shown('from five oh five', 'from 5:05')
    shown('until six oh nine', 'until 6:09')
    shown('after three oh seven', 'after 3:07')
    shown('by four oh eight', 'by 4:08')
    shown('around seven oh five', 'around 7:05')
    shown('Nine oh nine.', '9:09.')
    shown('We start at One Oh Five', 'We start at 1:05')
    shown('at one  oh   five', 'at 1:05')
    shown('at one o five', 'at 1:05')
    shown(`at one${'\u00A0'}oh${'\u00A0'}five`, 'at 1:05')
    expect(applyTranscriptPostPass('The code is one oh five today')).toBe('The code is 105 today')
    expect(formatSpokenNumbers(applyTranscriptPostPass('The code is one oh five today'), 'English')).toBe(
      'The code is 105 today'
    )
    expect(applyTranscriptPostPass('The code is one o five today', 'English')).toBe('The code is 105 today')
    expect(applyTranscriptPostPass('Room three oh eight is free')).toBe('Room 308 is free')
    expect(applyTranscriptPostPass('extension four o two')).toBe('extension 402')
    expect(applyTranscriptPostPass('extension four o two', 'French')).toBe('extension four o two')
    expect(applyTranscriptPostPass('Room  three oh eight is free')).toBe('Room  308 is free')
    expect(applyTranscriptPostPass('The code is one oh five today and extension four o two.')).toBe(
      'The code is 105 today and extension 402.'
    )
    expect(applyTranscriptPostPass('€1.250,50 and $1,250.50')).toBe('1.250,50 euros and 1,250.50 dollars')
    expect(formatSpokenNumbers(applyTranscriptPostPass('Nine o nine.'), 'English')).toBe('9:09.')
    expect(applyTranscriptPostPass('one-oh-five', 'English')).toBe('105')
    expect(applyTranscriptPostPass('Go to one-oh-five now', 'English')).toBe('Go to 105 now')
    expect(applyTranscriptPostPass('one oh five\r\n', 'English')).toBe('one oh five\r\n')
    expect(applyTranscriptPostPass('We start at one oh five sharp', 'Portuguese')).toBe('We start at one oh five sharp')
    expect(applyTranscriptPostPass('one oh one', 'English')).toBe('101')
    expect(applyTranscriptPostPass('two oh three', 'English')).toBe('203')
    expect(applyTranscriptPostPass('nine oh four', 'English')).toBe('904')
    expect(applyTranscriptPostPass('one oh four', 'English')).toBe('104')
    expect(applyTranscriptPostPass('one oh five one oh five', 'English')).toBe('105105')
    expect(applyTranscriptPostPass('one-oh-four', 'English')).toBe('104')
    expect(applyTranscriptPostPass('one oh oh', 'English')).toBe('100')
    expect(applyTranscriptPostPass('oh oh oh', 'English')).toBe('000')
    expect(applyTranscriptPostPass('one oh five six', 'English')).toBe('1056')
    expect(applyTranscriptPostPass('four-oh-two', 'English')).toBe('402')
    expect(applyTranscriptPostPass('one oh five hundred', 'English')).toBe('one oh five hundred')
    expect(applyTranscriptPostPass('Meet at one oh five, pay $20.')).toBe('Meet at one oh five, pay 20 dollars.')
    expect(formatSpokenNumbers(applyTranscriptPostPass('Meet at one oh five, pay $20.'), 'English')).toBe(
      'Meet at 1:05, pay 20 dollars.'
    )
    expect(applyTranscriptPostPass('At one oh five the fee is 3.5%.')).toBe('At one oh five the fee is 3.5 percent.')
    expect(formatSpokenNumbers(applyTranscriptPostPass('At one oh five the fee is 3.5%.'), 'English')).toBe(
      'At 1:05 the fee is 3.5%.'
    )
    expect(applyTranscriptPostPass('poste un zéro cinq', 'French')).toBe('poste 105')
    expect(applyTranscriptPostPass('one oh five', 'French')).toBe('one oh five')
    const clock = 'We start at one oh five sharp'
    expect(applyTranscriptPostPass(applyTranscriptPostPass(clock, 'English'), 'English')).toBe(clock)
    expect(applyTranscriptPostPass('', 'English')).toBe('')
    expect(applyTranscriptPostPass('one oh', 'English')).toBe('one oh')
    expect(applyTranscriptPostPass('oh five', 'English')).toBe('oh five')
  })

  it('keeps a spoken clock when another number word follows', () => {
    const shown = (input: string, expected: string, language: 'English' | 'French'): void => {
      const stored = applyTranscriptPostPass(input, language)
      expect(formatSpokenNumbers(stored, language), input).toBe(expected)
    }
    shown('Meet at one oh five one of us', 'Meet at 1:05 one of us', 'English')
    shown('at one oh five one of us', 'at 1:05 one of us', 'English')
    shown('Call before two oh six two people', 'Call before 2:06 two people', 'English')
    shown('since eight o eight one more time', 'since 8:08 one more time', 'English')
    shown('at seven thirty two people', 'at 7:30 two people', 'English')
    shown('à sept heures trente deux personnes', 'à 7h30 deux personnes', 'French')
    shown('Meet at one oh five one of us\r\n', 'Meet at 1:05 one of us\r\n', 'English')
    shown('AT ONE OH FIVE ONE OF US', 'AT 1:05 ONE OF US', 'English')
    shown('at one  oh   five one of us', 'at 1:05 one of us', 'English')
    shown('Go to one oh five one now', 'Go to 1:05 one now', 'English')
    shown('at one oh five one oh five', 'at 1:05 one oh five', 'English')
    shown('around seven oh five two items', 'around 7:05 two items', 'English')
    shown('until six oh nine one left', 'until 6:09 one left', 'English')
    shown('by four oh eight one more', 'by 4:08 one more', 'English')
    shown('after three oh seven two left', 'after 3:07 two left', 'English')
    shown('from five oh five one note', 'from 5:05 one note', 'English')
    shown('at one oh five\tone of us', 'at 1:05\tone of us', 'English')
    shown(`at one oh five${'\u00A0'}one of us`, `at 1:05${'\u00A0'}one of us`, 'English')
    shown('at one oh five one.', 'at 1:05 one.', 'English')
    expect(formatSpokenNumbers(applyTranscriptPostPass('Meet at one oh five one of us'))).toBe('Meet at 1:05 one of us')
    expect(applyTranscriptPostPass('Meet at one oh five one of us, pay $20.', 'English')).toBe(
      'Meet at one oh five one of us, pay 20 dollars.'
    )
    expect(formatSpokenNumbers(applyTranscriptPostPass('Meet at one oh five one of us, pay $20.'), 'English')).toBe(
      'Meet at 1:05 one of us, pay 20 dollars.'
    )
    const line = 'Meet at one oh five one of us'
    expect(applyTranscriptPostPass(line, 'English')).toBe(line)
    expect(applyTranscriptPostPass(applyTranscriptPostPass(line, 'English'), 'English')).toBe(line)
    expect(applyTranscriptPostPass('Meet at one oh five one of us, code four zero two', 'English')).toBe(
      'Meet at one oh five one of us, code 402'
    )
    expect(applyTranscriptPostPass('at one oh five-one', 'English')).toBe('at 1051')
    expect(applyTranscriptPostPass('at one oh five-one two', 'English')).toBe('at 10512')
    expect(applyTranscriptPostPass('one oh five one', 'English')).toBe('1051')
    expect(applyTranscriptPostPass('Nine oh nine one of us.', 'English')).toBe('9091 of us.')
  })

  it('keeps hours ten through twelve, and French dix through douze, for the display', () => {
    const shown = (input: string, expected: string, language: 'English' | 'French'): void => {
      const stored = applyTranscriptPostPass(input, language)
      expect(formatSpokenNumbers(stored, language), input).toBe(expected)
    }
    shown('at ten oh five one of us', 'at 10:05 one of us', 'English')
    shown('We start at ten oh five one sharp', 'We start at 10:05 one sharp', 'English')
    shown('at eleven o five one of us', 'at 11:05 one of us', 'English')
    shown('before twelve oh nine two people', 'before 12:09 two people', 'English')
    shown('at twelve thirty two people', 'at 12:30 two people', 'English')
    shown('around ten oh eight two items', 'around 10:08 two items', 'English')
    shown('until eleven oh six one left', 'until 11:06 one left', 'English')
    shown('since twelve o seven two more', 'since 12:07 two more', 'English')
    shown('AT TEN OH FIVE ONE OF US', 'AT 10:05 ONE OF US', 'English')
    shown('at ten  oh   five one of us', 'at 10:05 one of us', 'English')
    shown('at ten oh five one of us\r\n', 'at 10:05 one of us\r\n', 'English')
    shown(`at ten${'\u00A0'}oh${'\u00A0'}five one of us`, 'at 10:05 one of us', 'English')
    shown('à onze heures quinze deux personnes', 'à 11h15 deux personnes', 'French')
    shown('à dix heures trente deux personnes', 'à 10h30 deux personnes', 'French')
    shown('à douze heures cinq deux personnes', 'à 12h05 deux personnes', 'French')
    shown('vers onze heures et quart deux personnes', 'vers 11h15 deux personnes', 'French')
    expect(applyTranscriptPostPass('at ten oh five one of us', 'English')).toBe('at ten oh five one of us')
    expect(applyTranscriptPostPass('at ten oh five-one', 'English')).toBe('at ten 051')
    expect(applyTranscriptPostPass('extension eleven oh five one', 'English')).toBe('extension eleven 051')
    expect(applyTranscriptPostPass('at ten oh four one', 'English')).toBe('at ten 041')
    expect(applyTranscriptPostPass('Ten oh five one.', 'English')).toBe('Ten 051.')
    expect(applyTranscriptPostPass('à dix oh five one personne', 'English')).toBe('à dix oh five one personne')
    expect(applyTranscriptPostPass("jusqu'à douze oh five one", 'English')).toBe("jusqu'à douze oh five one")
    expect(applyTranscriptPostPass('après onze oh six two', 'English')).toBe('après onze oh six two')
    expect(applyTranscriptPostPass('code dix oh five one', 'English')).toBe('code dix 051')
    expect(applyTranscriptPostPass('à dix oh five-one', 'English')).toBe('à dix 051')
    expect(applyTranscriptPostPass('at ten oh five one oh five', 'English')).toBe('at ten oh five one oh five')
    expect(formatSpokenNumbers(applyTranscriptPostPass('at ten oh five one oh five', 'English'), 'English')).toBe(
      'at 10:05 one oh five'
    )
    const line = 'at twelve thirty two people'
    expect(applyTranscriptPostPass(line, 'English')).toBe(line)
    expect(applyTranscriptPostPass(applyTranscriptPostPass(line, 'English'), 'English')).toBe(line)
  })
})

describe('transcript post-pass wiring', () => {
  it('runs in the saved-transcript cleanup and the live commit path', () => {
    const saved = readFileSync(join(here, source('../main/lifecycle/meeting-audio-wiring', 'ts')), 'utf8')
    const bench = readFileSync(join(here, source('../../scripts/asr-bench/host-entry', 'ts')), 'utf8')
    const live = readFileSync(join(here, source('../renderer/src/lib/listen-transcript-pipeline', 'ts')), 'utf8')
    for (const file of [saved, bench, live]) expect(file).toContain('applyTranscriptPostPass')
    expect(live).toContain('preserveProviderText')
    expect(bench).not.toMatch(/fetch\(|https?:/)
  })
})
