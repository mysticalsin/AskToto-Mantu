import { describe, expect, it } from 'vitest'
import { visionSwitchAdvice } from './vision-advice'

const base = {
  blocked: 'dust' as const,
  candidates: ['anthropic', 'openai', 'claude-cli'] as const,
  isReady: (p: string) => p === 'claude-cli',
  restricted: false
}

describe('visionSwitchAdvice: only usable options', () => {
  it('names a ready provider', () => {
    expect(visionSwitchAdvice({ ...base, label: (p) => p })).toContain('claude-cli')
  })

  it('never names a provider that is not configured', () => {
    const text = visionSwitchAdvice({ ...base, isReady: () => false, label: (p) => `L:${p}` })
    expect(text).not.toMatch(/L:anthropic|L:openai|L:claude-cli/)
    expect(text).toMatch(/company AI/)
    expect(text).toMatch(/without a screen capture/)
  })

  it('says so when an organization policy leaves no screen-capable provider', () => {
    const text = visionSwitchAdvice({ ...base, candidates: [], isReady: () => false, restricted: true, label: (p) => p })
    expect(text).toMatch(/approved providers/)
  })
})
