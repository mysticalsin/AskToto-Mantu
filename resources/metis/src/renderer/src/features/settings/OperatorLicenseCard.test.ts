import { describe, expect, it } from 'vitest'
import { licenceLead } from './OperatorLicenseCard'

describe('licence card', () => {
  it('invites the administrator licence when managed AI is not connected yet', () => {
    expect(licenceLead(false)).toBe(
      'Paste the licence your administrator provided. Métis checks this device before managed AI turns on.'
    )
    expect(licenceLead(false)).not.toContain('cannot connect')
  })

  it('keeps the activation sentence once a seat is connected, and while status is still loading', () => {
    const connected =
      'Activate the licence your administrator provided. Métis verifies this device and connects managed AI automatically; no personal API key is needed.'
    expect(licenceLead(true)).toBe(connected)
    expect(licenceLead(undefined)).toBe(connected)
  })
})
