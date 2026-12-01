import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../../test-helpers/module-source'

describe('FITO-185-X useLicenseGate fail-open', () => {
  const source = readModuleSource(__dirname, './use-license-gate').text

  it('fails open with allowed:true on the 5000ms timer and on reject', () => {
    expect(source).toMatch(/const failOpen: LicenseGateVerdict = \{ gateEnabled: true, allowed: true \}/)
    expect(source).toMatch(/window\.setTimeout\(\(\) => \{\s*if \(!cancelled\) setLicenseGate\(failOpen\)\s*\}, 5000\)/)
    expect(source).toMatch(/\(\) => \{\s*if \(!cancelled\) setLicenseGate\(failOpen\)\s*\}/)
  })
})
