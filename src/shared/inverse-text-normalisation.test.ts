import { describe, expect, it } from 'vitest'
import { applyCustomSpokenRules, formatSpokenNumbers } from './inverse-text-normalisation'

describe('inverse text normalisation: English', () => {
  it.each([
    ['Let us meet at ten thirty tomorrow', 'Let us meet at 10:30 tomorrow'],
    ['ten thirty', '10:30'],
    ['Call me at nine fifteen.', 'Call me at 9:15.'],
    ['We start at ten oh five sharp', 'We start at 10:05 sharp'],
    ['See you at half past ten', 'See you at 10:30'],
    ['Before quarter past nine', 'Before 9:15'],
    ['The window is 10h30 to 12h', 'The window is 10:30 to 12h'],
    ['Marie will present on March 12 at 1030.', 'Marie will present on March 12 at 10:30.'],
    ['That is 50 percent of it', 'That is 50% of it'],
    ['Growth was 3.5 percent', 'Growth was 3.5%']
  ])('%s', (input, expected) => {
    expect(formatSpokenNumbers(input, 'English')).toBe(expected)
  })

  it.each([
    'We invited ten thirty people',
    'There are ten, thirty is the limit',
    'I have ten thirty-minute calls',
    'Chapter one hundred twenty'
  ])('leaves %s untouched', (text) => {
    expect(formatSpokenNumbers(text, 'English')).toBe(text)
  })

  it('does not rewrite quantities, ranges, or decimals as clock times', () => {
    const unchanged = [
      'Prices went from 245 to 330 dollars',
      'around 130 people joined',
      'Set it to 1030.5 hertz',
      'the stock closed at 145 dollars'
    ]
    for (const text of unchanged) expect(formatSpokenNumbers(text, 'English')).toBe(text)
    // The percent rule still applies; the clock rule must not turn 115 into 1:15.
    expect(formatSpokenNumbers('Revenue grew by 115 percent', 'English')).toBe('Revenue grew by 115%')
    expect(formatSpokenNumbers('at 1015 people', 'English')).toBe('at 1015 people')
    expect(formatSpokenNumbers('at 1030.', 'English')).toBe('at 10:30.')
    expect(formatSpokenNumbers('at 1130 employees', 'English')).toBe('at 1130 employees')
    expect(formatSpokenNumbers('before 1045 requests', 'English')).toBe('before 1045 requests')
    expect(formatSpokenNumbers('after 1215 rows', 'English')).toBe('after 1215 rows')
    expect(formatSpokenNumbers('at 1030%', 'English')).toBe('at 1030%')
    expect(formatSpokenNumbers('Meet at 1030 tomorrow', 'English')).toBe('Meet at 1030 tomorrow')
    expect(formatSpokenNumbers('at 1030 am', 'English')).toBe('at 10:30 am')
    expect(formatSpokenNumbers('at 930 a.m.', 'English')).toBe('at 9:30 a.m.')
  })
})

describe('inverse text normalisation: French', () => {
  it.each([
    ['On se voit à dix heures trente', 'On se voit à 10h30'],
    ['Rendez-vous à dix heures et demie', 'Rendez-vous à 10h30'],
    ['Rendez-vous à dix heures et quart.', 'Rendez-vous à 10h15.'],
    ['Réunion à quatorze heures', 'Réunion à 14h'],
    ['dix heures trente', '10h30'],
    ['La réunion est à 10:30', 'La réunion est à 10h30'],
    ['La réunion est à 10 h 30', 'La réunion est à 10h30'],
    ['La réunion dure 1h30', 'La réunion dure 1h30'],
    ['Soit 50 pour cent du total', 'Soit 50 % du total']
  ])('%s', (input, expected) => {
    expect(formatSpokenNumbers(input, 'French')).toBe(expected)
  })

  it('leaves a plain count of hours alone', () => {
    expect(formatSpokenNumbers('Il a attendu dix heures dans le froid', 'French')).toBe(
      'Il a attendu dix heures dans le froid'
    )
  })
})

describe('inverse text normalisation: Portuguese', () => {
  it.each([
    ['A reunião é às dez e meia', 'A reunião é às 10h30'],
    ['Nos vemos às dez horas', 'Nos vemos às 10h'],
    ['Começa às dez e trinta.', 'Começa às 10h30.'],
    ['Termina às onze e quarenta e cinco', 'Termina às 11h45'],
    ['dez e meia', '10h30'],
    ['A reunião é às 10:30', 'A reunião é às 10h30'],
    ['Dura 1h30', 'Dura 1h30'],
    ['Cerca de 50 por cento', 'Cerca de 50%']
  ])('%s', (input, expected) => {
    expect(formatSpokenNumbers(input, 'Portuguese')).toBe(expected)
  })

  it('leaves a quantity that is not a clock time alone', () => {
    expect(formatSpokenNumbers('Comprei dez e meia dúzia de ovos', 'Portuguese')).toBe(
      'Comprei dez e meia dúzia de ovos'
    )
  })
})

describe('inverse text normalisation: Spanish', () => {
  it.each([
    ['Nos vemos a las diez y media', 'Nos vemos a las 10:30'],
    ['Empieza a las diez y cuarto.', 'Empieza a las 10:15.'],
    ['Termina a las once y cuarenta y cinco', 'Termina a las 11:45'],
    ['A las diez y treinta', 'A las 10:30'],
    ['diez y media', '10:30'],
    ['La reunión dura 1h30', 'La reunión dura 1:30'],
    ['Son 10h30 en punto', 'Son 10:30 en punto'],
    ['Casi el 50 por ciento', 'Casi el 50 %']
  ])('%s', (input, expected) => {
    expect(formatSpokenNumbers(input, 'Spanish')).toBe(expected)
  })
})

describe('inverse text normalisation: safety', () => {
  it('is idempotent and a no-op for other languages and empty text', () => {
    const once = formatSpokenNumbers('A reunião é às dez e meia, 50 por cento', 'Portuguese')
    expect(formatSpokenNumbers(once, 'Portuguese')).toBe(once)
    expect(formatSpokenNumbers('zehn Uhr dreißig', 'German')).toBe('zehn Uhr dreißig')
    expect(formatSpokenNumbers('', 'English')).toBe('')
  })

  it('infers the language from the text when none is tagged', () => {
    expect(formatSpokenNumbers('Nos vemos a las diez y media', undefined)).toBe('Nos vemos a las 10:30')
  })
})

describe('transcriptDisplayText', () => {
  it('formats by the tagged language and returns other lines unchanged', async () => {
    const { transcriptDisplayText } = await import('./inverse-text-normalisation')
    expect(transcriptDisplayText({ text: 'See you at ten thirty', lang: 'English' })).toBe('See you at 10:30')
    expect(transcriptDisplayText({ text: 'Ciao a tutti' })).toBe('Ciao a tutti')
  })
})

describe('inverse text normalisation: fractions, ordinals, measurements, and custom spoken rules', () => {
  it.each([
    ['We finished three quarters of the deck', 'We finished 3/4 of the deck'],
    ['Add one half cup of water', 'Add 1/2 cup of water'],
    ['Almost two thirds agreed', 'Almost 2/3 agreed'],
    ['About three-quarters done', 'About 3/4 done']
  ])('normalises common fraction: %s', (input, expected) => {
    expect(formatSpokenNumbers(input, 'English')).toBe(expected)
  })

  it.each([
    ['This is the twenty first slide', 'This is the 21st slide'],
    ['On the thirty-second floor', 'On the 32nd floor'],
    ['The forty third edition', 'The 43rd edition'],
    ['On March third we launch', 'On March 3rd we launch'],
    ['The twentieth milestone', 'The 20th milestone']
  ])('normalises ordinals: %s', (input, expected) => {
    expect(formatSpokenNumbers(input, 'English')).toBe(expected)
  })

  it('does not rewrite bare prose ordinals like first or second', () => {
    expect(formatSpokenNumbers('First, wait a second before sending', 'English')).toBe(
      'First, wait a second before sending'
    )
  })

  it.each([
    ['We ran five kilometers today', 'We ran 5 km today'],
    ['The file is ten megabytes large', 'The file is 10 MB large'],
    ['Needs twenty five gigabytes free', 'Needs 25 GB free'],
    ['Latency was two hundred milliseconds', 'Latency was 200 ms'],
    ['Package weighs 2.5 kilograms', 'Package weighs 2.5 kg'],
    ['Driving at sixty miles per hour', 'Driving at 60 mph']
  ])('normalises simple measurements: %s', (input, expected) => {
    expect(formatSpokenNumbers(input, 'English')).toBe(expected)
  })

  it('applies user-defined customSpokenRules safely on word boundaries and skips disabled rules and URLs', () => {
    const rules = [
      { id: 'r1', spoken: 'q four', written: 'Q4', enabled: true },
      { id: 'r2', spoken: 'cat', written: 'CAT', enabled: true },
      { id: 'r3', spoken: 'skip me', written: 'SKIPPED', enabled: false },
      { id: 'r4', spoken: 'price', written: '$100', enabled: true }
    ]
    expect(
      applyCustomSpokenRules('Our q four category has a cat, skip me, and price at https://q.four/cat', rules)
    ).toBe('Our Q4 category has a CAT, skip me, and $100 at https://q.four/cat')

    expect(
      formatSpokenNumbers('q four target', 'German', {
        customSpokenRules: [{ id: 'r1', spoken: 'q four', written: 'Q4', enabled: true }]
      })
    ).toBe('Q4 target')
  })
})
