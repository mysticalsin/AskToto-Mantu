import { describe, expect, it } from 'vitest'

import {
  assertAcceptedNotarization,
  requireXcode26,
  selectDeveloperIdIdentity
} from './build-native-mac-release.mjs'

describe('native Mac release signing gates', () => {
  it('selects only the expected team Developer ID Application identity', () => {
    const identities = [
      '  1) AAAA "Apple Development: Example (TEAM123456)"',
      '  2) BBBB "Developer ID Application: Example Ltd (TEAM123456)"',
      '  3) CCCC "Developer ID Application: Other Ltd (OTHER12345)"'
    ].join('\n')
    expect(selectDeveloperIdIdentity(identities, 'TEAM123456'))
      .toBe('Developer ID Application: Example Ltd (TEAM123456)')
    expect(() => selectDeveloperIdIdentity(identities, 'MISSING1234')).toThrow('expected exactly one')
    expect(() => selectDeveloperIdIdentity(
      identities + '\n  4) DDDD "Developer ID Application: Duplicate (TEAM123456)"',
      'TEAM123456'
    )).toThrow('expected exactly one')
  })

  it('requires an accepted notarization response with a submission id', () => {
    expect(assertAcceptedNotarization('{"status":"Accepted","id":"submission-id"}'))
      .toBe('submission-id')
    expect(() => assertAcceptedNotarization('{"status":"Invalid","id":"submission-id"}'))
      .toThrow('did not accept')
    expect(() => assertAcceptedNotarization('{"status":"Accepted"}')).toThrow('did not accept')
    expect(() => assertAcceptedNotarization('not-json')).toThrow('did not return JSON')
  })

  it('refuses an Xcode toolchain without the Foundation Models SDK', () => {
    expect(() => requireXcode26('Xcode 26.2\nBuild version 1')).not.toThrow()
    expect(() => requireXcode26('Xcode 16.4\nBuild version 1')).toThrow('Xcode 26')
    expect(() => requireXcode26('')).toThrow('Xcode 26')
  })
})
