import { describe, expect, it } from 'vitest'
import { dueDate } from './spoken-due'

// 2026-12-23 is a Wednesday, 2026-12-25 a Friday.
const WED = '2026-12-23'
const FRI = '2026-12-25'

describe('dueDate reads timing words from the day of the meeting', () => {
  it.each([
    ['2027-01-05', WED, '2027-01-05'],
    ['today', WED, WED],
    ["aujourd'hui", WED, WED],
    ['by end of day', WED, WED],
    ['tomorrow', WED, '2026-12-24'],
    ['demain matin', WED, '2026-12-24'],
    ['après-demain', WED, FRI],
    ['by Friday', WED, FRI],
    ['before Friday.', WED, FRI],
    ["d'ici vendredi", WED, FRI],
    ['vendredi en fin de journée', WED, FRI],
    ['by Monday', FRI, '2026-12-28'],
    ['next Friday', FRI, '2027-01-01'],
    ['vendredi prochain', FRI, '2027-01-01'],
    ['next Monday', WED, '2026-12-28'],
    ['end of month', WED, '2026-12-31'],
    ['by the end of the month', '2027-02-10', '2027-02-28'],
    ['à la fin du mois', '2028-02-10', '2028-02-29'],
    ['end of next month', WED, '2027-01-31'],
    ['fin du mois prochain', WED, '2027-01-31'],
    ['avant fin janvier', WED, '2027-01-31'],
    ['by the end of January', WED, '2027-01-31'],
    ['end of the year', WED, '2026-12-31'],
    ["d'ici la fin de l'année", WED, '2026-12-31'],
    ['January 15', WED, '2027-01-15'],
    ['by January 15th', WED, '2027-01-15'],
    ['le 15 janvier', WED, '2027-01-15'],
    ['1er février', WED, '2027-02-01'],
    ['December 31, 2026', WED, '2026-12-31'],
    ['Friday, December 25', WED, FRI],
    ['the 28th', WED, '2026-12-28'],
    ['le 15', WED, '2027-01-15'],
    ['within 10 days', WED, '2027-01-02'],
    ['dans 3 jours', WED, '2026-12-26']
  ])('%s, said on %s, is %s', (said, met, due) => {
    expect(dueDate(said, met)).toBe(due)
  })

  it.each([
    ['', WED],
    ['soon', WED],
    ['next week', WED],
    ['la semaine prochaine', WED],
    ['end of week', WED],
    ['after the board', WED],
    ['after Friday', WED],
    ['starting Monday', WED],
    ['Friday or Monday', WED],
    ['by Friday if legal agrees', WED],
    ['by Friday', FRI],
    ['this Friday', FRI],
    ['next Friday', WED],
    ['this Monday', WED],
    ['in two weeks', WED],
    ['within 5 business days', WED],
    ['end of October', WED],
    ['October 3', WED],
    ['Thursday December 25', WED],
    ['February 30', WED],
    ['15', WED],
    ['the 23rd', WED],
    ['by Friday', ''],
    ['by Friday', 'soon']
  ])('keeps only the words for %j said on %j', (said, met) => {
    expect(dueDate(said, met)).toBe('')
  })

  it('counts from the local day of a timestamped meeting, not from today', () => {
    const evening = new Date(2025, 2, 4, 23, 30).toISOString()
    expect(dueDate('tomorrow', evening)).toBe('2025-03-05')
  })
})
