import { describe, expect, it } from 'vitest'
import { signInSceneParts } from './OnboardingSignInScene'

// Feature 003 US2: first run's Sign in step. Microsoft first when the organisation set it up (Dust sign-in is gated on
// it), then Dust; an IT-locked other provider shows no Dust card.
describe('signInSceneParts', () => {
  const dust = { provider: 'dust' as const, managedKeys: [] as string[] }

  it('no Microsoft sign-in configured: Dust only', () => {
    expect(signInSceneParts({ auth: { configured: false, signedIn: false, enforced: false }, settings: dust })).toEqual({ microsoft: 'hidden', dust: true })
    expect(signInSceneParts({ auth: null, settings: dust })).toEqual({ microsoft: 'hidden', dust: true })
  })

  it('Microsoft configured and signed out: Microsoft first, Dust waits for it', () => {
    expect(signInSceneParts({ auth: { configured: true, signedIn: false }, settings: dust })).toEqual({ microsoft: 'needed', dust: false })
    expect(signInSceneParts({ auth: { configured: false, signedIn: false, enforced: true }, settings: dust })).toEqual({ microsoft: 'needed', dust: false })
  })

  it('Microsoft signed in: Dust next', () => {
    expect(signInSceneParts({ auth: { configured: true, signedIn: true }, settings: dust })).toEqual({ microsoft: 'done', dust: true })
  })

  it('IT locks another provider: no Dust card', () => {
    expect(signInSceneParts({ auth: null, settings: { provider: 'anthropic', managedKeys: ['provider'] } })).toEqual({ microsoft: 'hidden', dust: false })
    // an unlocked other provider still offers Dust (the user can switch)
    expect(signInSceneParts({ auth: null, settings: { provider: 'anthropic', managedKeys: [] } }).dust).toBe(true)
  })
})
