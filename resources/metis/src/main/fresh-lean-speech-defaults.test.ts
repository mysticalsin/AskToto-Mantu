import { describe, expect, it } from 'vitest'
import { FreshLeanSpeechAuthority } from './fresh-lean-speech-defaults'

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
