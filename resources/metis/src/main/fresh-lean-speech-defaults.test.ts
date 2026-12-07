import { describe, expect, it } from 'vitest'
import { FreshLeanSpeechAuthority, validSettingsKeysOnly } from './fresh-lean-speech-defaults'

describe('fresh lean speech authority', () => {
  it('records the compiled and verified package profile and nothing about a speech route', async () => {
    const authority = new FreshLeanSpeechAuthority()
    await authority.configure('lean', { status: 'verified', profile: 'lean' } as never, '/unused')
    expect(authority.compiledPackageProfile).toBe('lean')
    expect(authority.verifiedPackageProfile).toBe('lean')
    expect('project' in authority).toBe(false)
    expect('preserveProjectedRoute' in authority).toBe(false)
  })

  it('reads a package that did not verify as no profile', async () => {
    const authority = new FreshLeanSpeechAuthority()
    await authority.configure('lean', { status: 'invalid' } as never, '/unused')
    expect(authority.verifiedPackageProfile).toBeNull()
  })
})

describe('audioSource patches do not invent a capture mode', () => {
  it('keeps mic, system, and both, and drops a missing or malformed source', () => {
    expect(validSettingsKeysOnly({ audioSource: 'mic' })).toEqual({ audioSource: 'mic' })
    expect(validSettingsKeysOnly({ audioSource: 'system' })).toEqual({ audioSource: 'system' })
    expect(validSettingsKeysOnly({ audioSource: 'both' })).toEqual({ audioSource: 'both' })
    expect(validSettingsKeysOnly({})).not.toHaveProperty('audioSource')
    expect(validSettingsKeysOnly({ audioSource: undefined })).not.toHaveProperty('audioSource')
    expect(validSettingsKeysOnly({ temperature: 0.4 })).not.toHaveProperty('audioSource')
    for (const value of [null, '', ' ', 'WRONG', 'MIC', 'mic ', 'off', 0, false, [], {}]) {
      expect(validSettingsKeysOnly({ audioSource: value }), JSON.stringify(value)).toEqual({})
    }
  })
})
