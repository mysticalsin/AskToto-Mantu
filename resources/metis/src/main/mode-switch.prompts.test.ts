import { describe, expect, it } from 'vitest'
import { DEFAULT_MODE_PROMPTS } from '@shared/prompts'
import { promptCacheKey } from '@shared/operator'
import type { AskStart, Profile } from '@shared/ipc'
import { buildSystemParts } from './personas'
import { skillLockHashForMode } from './mode-skills'

const PROFILE: Profile = { name: '', role: '', company: '', resume: '', jobDescription: '', notes: '' }
const ask = (o: Partial<AskStart> = {}): AskStart =>
  ({ id: 'x', mode: 'answer', prompt: 'hi', history: [], ...o }) as AskStart
const lead = (mode: string): string => DEFAULT_MODE_PROMPTS[mode].slice(0, 60)

describe('mode switch between two asks', () => {
  it('builds each ask from the mode in effect, with a distinct cache key', () => {
    let mode = 'sales'
    const first = buildSystemParts(ask(), mode, PROFILE, {}, [])
    const key1 = promptCacheKey(mode, skillLockHashForMode(mode))
    mode = 'interview'
    const second = buildSystemParts(ask(), mode, PROFILE, {}, [])
    const key2 = promptCacheKey(mode, skillLockHashForMode(mode))
    expect(first.cachedPrefix).toContain(lead('sales'))
    expect(first.cachedPrefix).not.toContain(lead('interview'))
    expect(second.cachedPrefix).toContain(lead('interview'))
    expect(second.cachedPrefix).not.toContain(lead('sales'))
    expect(first.mode).toBe('sales')
    expect(second.mode).toBe('interview')
    expect(key1).toMatch(/^metis:sales:/)
    expect(key2).toMatch(/^metis:interview:/)
    expect(key1).not.toBe(key2)
  })

  it('the local summary path uses the mode recap layout, like the cloud recap', () => {
    const summary = buildSystemParts(ask({ mode: 'summary' }), 'sales', PROFILE, {}, [])
    expect(summary.cachedPrefix).toContain('Deal snapshot')
    const other = buildSystemParts(ask({ mode: 'summary' }), 'meeting', PROFILE, {}, [])
    expect(other.cachedPrefix).not.toContain('Deal snapshot')
  })

  it('a saved meeting recap uses the recap mode, not the current mode', () => {
    const recap = buildSystemParts(ask({ mode: 'recap', recapMode: 'sales' }), 'interview', PROFILE, {}, [])
    expect(recap.cachedPrefix).toContain('Deal snapshot')
    const summary = buildSystemParts(ask({ mode: 'summary', recapMode: 'sales' }), 'interview', PROFILE, {}, [])
    expect(summary.cachedPrefix).toContain('Deal snapshot')
    expect(summary.mode).toBe('sales')
  })
})
