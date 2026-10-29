import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./logger', () => ({ mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { devLeasePublicKeyForTests, getLicenseLeasePublicKeyRaw } from './license-lease-key'

const versions = process.versions as Record<string, string | undefined>
const originalElectron = versions.electron
const originalDefaultApp = (process as { defaultApp?: boolean }).defaultApp

function runAs(kind: 'packaged' | 'dev-electron' | 'plain-node'): void {
  if (kind === 'plain-node') delete versions.electron
  else versions.electron = '0.0.0-test'
  ;(process as { defaultApp?: boolean }).defaultApp = kind === 'dev-electron' ? true : undefined
}

afterEach(() => {
  if (originalElectron === undefined) delete versions.electron
  else versions.electron = originalElectron
  ;(process as { defaultApp?: boolean }).defaultApp = originalDefaultApp
})

describe('SEC-212 W6: a packaged build never trusts the public dev lease key', () => {
  it('returns no key for a packaged build with nothing provisioned', () => {
    runAs('packaged')
    expect(getLicenseLeasePublicKeyRaw()).toBeNull()
  })

  it('keeps the dev key for tests and unpackaged dev runs', () => {
    runAs('plain-node')
    expect(getLicenseLeasePublicKeyRaw()).toBe(devLeasePublicKeyForTests())
    runAs('dev-electron')
    expect(getLicenseLeasePublicKeyRaw()).toBe(devLeasePublicKeyForTests())
  })
})
