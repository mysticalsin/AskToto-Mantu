import { describe, expect, it, vi } from 'vitest'
import { readModuleSource } from '../../../test-helpers/module-source'
import { intakeVoiceAsk, voiceAskBlocked, type VoiceAskIntakeDeps } from './voice-ask-intake'

function deps(over: Partial<VoiceAskIntakeDeps> = {}) {
  const calls: string[] = []
  const run = vi.fn((_input: { prompt: string; inputOrigin: 'user-spoken-by-owner' }) => 'run-1')
  const d: VoiceAskIntakeDeps = {
    blocked: () => false,
    providerReady: () => true,
    expand: () => void calls.push('expand'),
    showAnswer: () => void calls.push('show'),
    run,
    remember: (id, q) => void calls.push(`remember:${id}:${q}`),
    ...over
  }
  return { d, calls, run }
}

describe('a spoken question reaching the renderer', () => {
  it('expands, shows the answer view and asks once, marked as spoken by the owner', () => {
    const seen = { current: null as string | null }
    const { d, calls, run } = deps()
    expect(intakeVoiceAsk(seen, { turnId: 't1', text: 'what is on my calendar' }, d)).toBe(true)
    expect(calls).toEqual(['expand', 'show', 'remember:run-1:what is on my calendar'])
    expect(run).toHaveBeenCalledWith({ prompt: 'what is on my calendar', inputOrigin: 'user-spoken-by-owner' })
  })

  it('a turn id is taken once: a repeat delivery asks nothing', () => {
    const seen = { current: null as string | null }
    const { d, run } = deps()
    intakeVoiceAsk(seen, { turnId: 't1', text: 'a b' }, d)
    expect(intakeVoiceAsk(seen, { turnId: 't1', text: 'a b' }, d)).toBe(false)
    expect(run).toHaveBeenCalledTimes(1)
    expect(intakeVoiceAsk(seen, { turnId: 't2', text: 'c d' }, d)).toBe(true)
  })

  it('does nothing behind the sign-in or onboarding gate, and does not replay later', () => {
    const seen = { current: null as string | null }
    let blocked = true
    const { d, run } = deps({ blocked: () => blocked })
    expect(intakeVoiceAsk(seen, { turnId: 't1', text: 'hello there' }, d)).toBe(false)
    blocked = false
    expect(intakeVoiceAsk(seen, { turnId: 't1', text: 'hello there' }, d)).toBe(false)
    expect(run).not.toHaveBeenCalled()
  })

  it('does nothing when no provider can answer', () => {
    const seen = { current: null as string | null }
    const { d, run } = deps({ providerReady: () => false })
    expect(intakeVoiceAsk(seen, { turnId: 't1', text: 'hello there' }, d)).toBe(false)
    expect(run).not.toHaveBeenCalled()
  })

  it('App subscribes to the bridge and routes through the intake, never to a settings write', () => {
    const ask = readModuleSource(__dirname, '../features/answer/useAskController').text
    expect(ask).toContain('useVoiceAsk({')
    expect(ask).toContain('voiceAskBlocked(')
    const hook = readModuleSource(__dirname, './use-conversation-bridge').text
    expect(hook).toMatch(/bridge\.onAsk\(/)
    expect(hook).toContain('intakeVoiceAsk(seen, message')
    expect(readModuleSource(__dirname, './voice-ask-intake').text).toContain("'user-spoken-by-owner'")
  })
})

describe('the renderer gate for a spoken question', () => {
  const signedIn = { configured: true, enforced: true, signedIn: true }
  it('is open only when onboarding is done and sign-in is satisfied', () => {
    expect(voiceAskBlocked({ onboardingDone: true }, signedIn)).toBe(false)
    expect(voiceAskBlocked({ onboardingDone: true }, { configured: false, enforced: false, signedIn: false })).toBe(
      false
    )
    expect(voiceAskBlocked({ onboardingDone: false }, signedIn)).toBe(true)
    expect(voiceAskBlocked(undefined, signedIn)).toBe(true)
    expect(voiceAskBlocked({ onboardingDone: true }, { configured: true, enforced: false, signedIn: false })).toBe(true)
  })

  it('an auth status that has not arrived yet counts as not signed in', () => {
    expect(voiceAskBlocked({ onboardingDone: true }, null)).toBe(true)
    expect(voiceAskBlocked({ onboardingDone: true }, undefined)).toBe(true)
  })
})
