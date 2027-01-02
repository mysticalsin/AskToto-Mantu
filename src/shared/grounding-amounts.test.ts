import { describe, expect, it } from 'vitest'
import { verifyNumericFact } from './grounding'

// A true amount must verify however it was written. Columns: what was said, claimed value, claimed unit.
const ACCEPTED: [string, number, string][] = [
  ['The pilot is priced at 48,000 euros.', 48_000, 'EUR'],
  ['The pilot is priced at 48.000 euros.', 48_000, 'EUR'],
  ['Le pilote est chiffré à 48 000 euros.', 48_000, 'EUR'],
  ['Le pilote est chiffré à 48\u00a0000 euros.', 48_000, 'EUR'],
  ['Le pilote est chiffré à 48\u202f000 €.', 48_000, 'EUR'],
  ['Le déploiement coûte 1 250 000 euros.', 1_250_000, 'EUR'],
  ['Le solde est de 48 000,50 euros.', 48_000.5, 'EUR'],
  ['The budget is EUR 48 000 this year.', 48_000, 'EUR'],
  ['The pilot is forty eight thousand euros.', 48_000, 'EUR'],
  ['Le pilote est à soixante quinze mille euros.', 75_000, 'EUR'],
  ['We signed for 48k euros.', 48_000, 'EUR'],
  ['We expect 1.2 million dollars.', 1_200_000, 'USD'],
  ['On attend 1,2 million de dollars.', 1_200_000, 'USD'],
  ["Une enveloppe de 2 millions d'euros.", 2_000_000, 'EUR'],
  ['Renewal is 210,000 dollars.', 210_000, 'USD'],
  ['Renewal is 210,000 US dollars.', 210_000, 'USD'],
  ['We pay 400,000 pounds a year.', 400_000, 'GBP'],
  ['We pay 400,000 pounds sterling a year.', 400_000, 'GBP'],
  ['Nous payons 400 000 livres sterling par an.', 400_000, 'GBP'],
  ['The fee is 90,000 CAD.', 90_000, 'CAD'],
  ['The fee is CAD 90,000.', 90_000, 'CAD'],
  ['The fee is 90,000 Canadian dollars.', 90_000, 'CAD'],
  ['Les honoraires sont de 90 000 dollars canadiens.', 90_000, 'CAD'],
  ['Les honoraires sont de 90 000 $ CA.', 90_000, 'CAD'],
  ['The fee is C$90,000.', 90_000, 'CAD'],
  ['The fee is 90,000 $ canadian.', 90_000, 'CAD'],
  ['The variance is -48 000 euros.', -48_000, 'EUR'],
  ['The range is 40,000-48,000 euros.', 48_000, 'EUR'],
  ['The fee is CHF 60,000.', 60_000, 'CHF'],
  ['Le forfait est de 60 000 francs suisses.', 60_000, 'CHF']
]

const REJECTED: [string, number, string | undefined][] = [
  // a different number
  ['Le pilote est chiffré à 48 000 euros.', 49_000, 'EUR'],
  ['Le pilote est chiffré à 48 000 euros.', 48, 'EUR'],
  ['Le pilote est chiffré à 48 000 euros.', 48, undefined],
  ['We expect 1.2 million dollars.', 1_200, 'USD'],
  // a different currency
  ['Le pilote est chiffré à 48 000 euros.', 48_000, 'USD'],
  ['Renewal is 210,000 dollars.', 210_000, 'EUR'],
  ['The fee is 90,000 Canadian dollars.', 90_000, 'USD'],
  ['Les honoraires sont de 90 000 dollars canadiens.', 90_000, 'USD'],
  ['Les honoraires sont de 90 000 dollars australiens.', 90_000, 'USD'],
  ['The fee is C$90,000.', 90_000, 'USD'],
  ['Les honoraires sont de 90 000 $ CA.', 90_000, 'USD'],
  ['Le forfait est de 60 000 francs.', 60_000, 'CHF'],
  ['We bought 48 livres for the office.', 48, 'GBP'],
  ['The fee is 90,000 $ canadian.', 90_000, 'USD'],
  // the opposite amount
  ['The variance is -48 000 euros.', 48_000, 'EUR'],
  ['The variance is \u221248,000 euros.', 48_000, 'EUR'],
  ['The variance is -$48,000.', 48_000, 'USD'],
  // a weight or a quantity, not money
  ['We ordered 10 000 pounds of steel.', 10_000, 'GBP'],
  ['We ordered 10,000 pounds of steel.', 10_000, 'GBP'],
  // a number that belongs to something else
  ['We signed in 2024 for the programme.', 2024, 'EUR'],
  ['In 2025 the team grows to 300 people, budget in euros.', 300, 'EUR'],
  ['The group employs 48 000 people in Europe.', 48_000, 'EUR'],
  ['We shipped 20 200 units.', 20_200, undefined]
]

const verdict = (said: string, value: number, unit: string | undefined): string =>
  verifyNumericFact({ value, quote: said, unit }, `Them: ${said}`)

describe('verifyNumericFact accepts the writing forms of an amount', () => {
  it.each(ACCEPTED)('%s -> %d %s', (said, value, unit) => {
    expect(verdict(said, value, unit)).toBe('verified')
  })
})

describe('verifyNumericFact with a claim that names no unit', () => {
  it('still verifies an amount whose currency was said in words', () => {
    expect(verdict('We pay four hundred thousand pounds a year.', 400_000, undefined)).toBe('verified')
    expect(verdict('The pilot is priced at 48,000 euros.', 48_000, undefined)).toBe('verified')
  })
})

describe('verifyNumericFact still rejects what was not said', () => {
  it.each(REJECTED)('%s -> %d %s', (said, value, unit) => {
    expect(verdict(said, value, unit)).toBe('unverified')
  })
})
