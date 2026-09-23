import { describe, expect, it } from 'vitest'
import { licenseGenerateRequest } from '../client/license-request'

describe('licenseGenerateRequest', () => {
  it('sends an explicit lifetime discriminator without days', () => {
    expect(licenseGenerateRequest('lifetime')).toEqual({ duration: 'lifetime' })
  })

  it('keeps day-based issuance as a numeric days request', () => {
    expect(licenseGenerateRequest('30')).toEqual({ days: 30 })
    expect(licenseGenerateRequest('365')).toEqual({ days: 365 })
  })
})
