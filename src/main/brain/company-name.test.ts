/** The same company only when letters, digits and legal form all agree. Invented companies only. */
import { describe, expect, it } from 'vitest'

interface Names {
  companyKey: (name: string) => string
  companyBase: (name: string) => string
}
const load = async (): Promise<Names> => {
  const path = './company-name'
  return (await import(path)) as Names
}

describe('company names', () => {
  it('reads one legal form in any spelling as the same company', async () => {
    const { companyKey } = await load()
    for (const [a, b] of [
      ['Northwind Inc', 'northwind, Inc.'],
      ['Northwind Inc', 'Northwind Incorporated'],
      ['Northwind Ltd', 'Northwind Limited'],
      ['Northwind S.A.', 'Northwind SA'],
      ['Société Ferro SARL', 'Societe Ferro S.A.R.L.']
    ])
      expect(companyKey(a!), a).toBe(companyKey(b!))
  })

  it('keeps different or missing legal forms apart, but knows they share a name', async () => {
    const { companyKey, companyBase } = await load()
    for (const [a, b] of [
      ['Northwind SA', 'Northwind GmbH'],
      ['Delta', 'Delta Co'],
      ['Northwind', 'Northwind Inc']
    ]) {
      expect(companyKey(a!), a).not.toBe(companyKey(b!))
      expect(companyBase(a!), a).toBe(companyBase(b!))
    }
  })

  it('keeps names apart that differ in any script', async () => {
    const { companyKey } = await load()
    expect(companyKey('Acme 中国')).not.toBe(companyKey('Acme 日本'))
    expect(companyKey('Acme 中国')).not.toBe(companyKey('Acme'))
    expect(companyKey('Ромашка')).not.toBe(companyKey('Василёк'))
  })

  it('keeps names apart that differ only by &, + or #', async () => {
    const { companyKey, companyBase } = await load()
    for (const [a, b] of [
      ['AT&T', 'ATT'],
      ['H&M', 'HM'],
      ['C# Labs', 'C Labs'],
      ['A+ Energy', 'A Energy']
    ]) {
      expect(companyKey(a!), a).not.toBe(companyKey(b!))
      expect(companyBase(a!), a).not.toBe(companyBase(b!))
    }
  })
})
