import { describe, expect, it } from 'vitest'
import { allowsAutomaticAsrSetup, LEAN_BACKUP_NOTE, leanCloudRow } from './product-speech-onboarding'

describe('product package onboarding speech setup', () => {
  it('keeps automatic ASR ensure in the legacy full flow only', () => {
    expect(allowsAutomaticAsrSetup('legacy', 'offered')).toBe(true)
    expect(allowsAutomaticAsrSetup('legacy', 'required')).toBe(true)
  })

  it('never starts optional model setup for lean, invalid, or unresolved package identity', () => {
    expect(allowsAutomaticAsrSetup('lean', 'offered')).toBe(false)
    expect(allowsAutomaticAsrSetup('invalid', 'offered')).toBe(false)
    expect(allowsAutomaticAsrSetup('pending', 'offered')).toBe(false)
    expect(allowsAutomaticAsrSetup('legacy', 'blocked')).toBe(false)
  })

  it('tells a lean install the backup downloads automatically, without claiming on-device speech is ready', () => {
    const row = leanCloudRow(null, false, 'offered')
    expect(row.detail).toBe(`Checking the approved cloud speech route… ${LEAN_BACKUP_NOTE}`)
    expect(LEAN_BACKUP_NOTE).toBe('An on-device backup downloads automatically.')
    expect(row.detail).not.toMatch(/on-device speech (is )?(ready|available)/i)
    expect(leanCloudRow(null, true, 'required').detail).toContain(LEAN_BACKUP_NOTE)
  })

  it('stays silent about the backup when the organization blocks the local speech pack', () => {
    expect(leanCloudRow(null, false, 'blocked').detail).toBe('Checking the approved cloud speech route…')
  })
})
