import { describe, expect, it } from 'vitest'
import { shouldShowDustAskPrompt } from './DustAskPrompt'

// Feature 003 FR-007: a Dust answer with Dust signed out shows the sign-in card in place, never a trip to Settings.
describe('shouldShowDustAskPrompt', () => {
  const signedOut = { provider: 'dust' as const, providerReady: false, localFallbackReady: false }
  const signedIn = { ...signedOut, providerReady: true }

  it('opened by the Ask path: shown even after sign-in made Dust ready, so "Ask again" stays reachable', () => {
    expect(shouldShowDustAskPrompt({ settings: signedOut, open: true, nudgeAllowed: false })).toBe(true)
    expect(shouldShowDustAskPrompt({ settings: signedIn, open: true, nudgeAllowed: false })).toBe(true)
  })

  it('the quiet nudge: only while signed out, where the surface allows it, and not when on-device AI answers', () => {
    expect(shouldShowDustAskPrompt({ settings: signedOut, open: false, nudgeAllowed: true })).toBe(true)
    expect(shouldShowDustAskPrompt({ settings: signedOut, open: false, nudgeAllowed: false })).toBe(false)
    expect(shouldShowDustAskPrompt({ settings: signedIn, open: false, nudgeAllowed: true })).toBe(false)
    expect(shouldShowDustAskPrompt({ settings: { ...signedOut, localFallbackReady: true }, open: false, nudgeAllowed: true })).toBe(false)
  })

  it('another provider never shows the Dust card', () => {
    const other = { provider: 'anthropic' as const, providerReady: false, localFallbackReady: false }
    expect(shouldShowDustAskPrompt({ settings: other, open: true, nudgeAllowed: true })).toBe(false)
    expect(shouldShowDustAskPrompt({ settings: null, open: true, nudgeAllowed: true })).toBe(false)
  })
})
