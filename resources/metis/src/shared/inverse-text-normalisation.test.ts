import { describe, expect, it } from 'vitest'
import { formatSpokenNumbers } from './inverse-text-normalisation'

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
    expect(formatSpokenNumbers('Il a attendu dix heures dans le froid', 'French')).toBe('Il a attendu dix heures dans le froid')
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
    expect(formatSpokenNumbers('Comprei dez e meia dúzia de ovos', 'Portuguese')).toBe('Comprei dez e meia dúzia de ovos')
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
