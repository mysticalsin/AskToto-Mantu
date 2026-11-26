import { describe, expect, it } from 'vitest'
import { OBJECTION_PHRASES, detectObjection, foldText, tokenize } from './objection'
import type { ObjectionLang } from './objection'

describe('objection detector', () => {
  it('folds case and accents', () => {
    expect(foldText('ARRÊTE Ça')).toBe('arrete ca')
    expect(tokenize("N’enregistre PAS!")).toEqual(['n', 'enregistre', 'pas'])
  })

  const langs = Object.keys(OBJECTION_PHRASES) as ObjectionLang[]
  for (const lang of langs) {
    for (const phrase of OBJECTION_PHRASES[lang]) {
      it(`${lang}: matches "${phrase}" plain, upper-cased, accent-stripped and in a sentence`, () => {
        expect(detectObjection(phrase)?.lang).toBeDefined()
        expect(detectObjection(phrase.toUpperCase())).not.toBeNull()
        expect(detectObjection(foldText(phrase))).not.toBeNull()
        expect(detectObjection(`Hey everyone, ${phrase}, thanks!`)).not.toBeNull()
      })
    }
  }

  it('reports the language of the match', () => {
    expect(detectObjection('Please stop recording')?.lang).toBe('en')
    expect(detectObjection("Arrête l'enregistrement s'il te plaît")?.lang).toBe('fr')
    expect(detectObjection('Pare de gravar por favor')?.lang).toBe('pt')
    expect(detectObjection('Por favor, no grabes')?.lang).toBe('es')
    expect(detectObjection('Bitte Aufnahme stoppen')?.lang).toBe('de')
  })

  it('handles curly apostrophes and the ASCII fallbacks', () => {
    expect(detectObjection('Don’t record this')).not.toBeNull()
    expect(detectObjection("n'enregistrez pas")).not.toBeNull()
    expect(detectObjection('Nao grave')).not.toBeNull()
    expect(detectObjection('Stop METIS')).not.toBeNull()
    expect(detectObjection('Remove Métis from the call')).not.toBeNull()
  })

  it('does not match ordinary meeting talk', () => {
    const negatives = [
      '',
      '   ',
      'stop',
      'recording',
      'the recording stopped working yesterday',
      'we should record a demo later',
      'I will stop by after lunch',
      'Can you share the recording link afterwards?',
      'stopped recording',
      'unrecording is not a word',
      'stop recordings', // plural is a different token: documented precision limit
      'metis is a nice name',
      'remove the metis logo from slide four',
      'record stop',
      'aufnahme',
      'nicht',
      'grabes',
      'pare',
      'enregistre',
      'Let us stop and record the decision in the doc'
    ]
    for (const n of negatives) {
      // "remove the metis logo" has tokens between remove and metis, so it must not match.
      expect(detectObjection(n), n).toBeNull()
    }
  })

  it('does not return matched text (content-free result)', () => {
    expect(Object.keys(detectObjection('stop recording') ?? {})).toEqual(['lang'])
  })
})
