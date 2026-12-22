/** One company is one record; two companies never become one. Invented companies only. */
import { describe, expect, it } from 'vitest'
import { companyKey, sameCompany } from './company-name'

describe('companyKey', () => {
  it('ignores a legal suffix at the end of a name', () => {
    for (const name of [
      'Northwind Inc',
      'Northwind, Inc.',
      'Northwind Ltd',
      'Northwind LLC',
      'Northwind L.L.C.',
      'Northwind SA',
      'Northwind S.A.',
      'Northwind SAS',
      'Northwind SARL',
      'Northwind GmbH',
      'Northwind AG',
      'Northwind BV',
      'Northwind B.V.',
      'Northwind NV',
      'Northwind SpA',
      'Northwind S.p.A.',
      'Northwind SL',
      'Northwind Pty Ltd',
      'Northwind PLC',
      'Northwind Corp.',
      'Northwind Co.'
    ])
      expect(companyKey(name), name).toBe('northwind')
  })

  it('keeps names that differ in any other word apart', () => {
    expect(sameCompany('Northwind', 'Northwind Trading')).toBe(false)
    expect(sameCompany('Blue Lagoon Spa', 'Blue Lagoon')).toBe(false)
    expect(sameCompany('Inc Magazine', 'Magazine')).toBe(false)
    expect(sameCompany('Ferro & Co', 'Ferro')).toBe(false)
  })

  it('never drops the whole name', () => {
    expect(companyKey('SA')).toBe('sa')
    expect(companyKey('Inc.')).toBe('inc')
  })
})
