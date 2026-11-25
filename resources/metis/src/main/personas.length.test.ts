import { describe, expect, it } from 'vitest'
import { buildSystemParts } from './personas'
import type { AskStart, Profile } from '@shared/ipc'

const EMPTY_PROFILE: Profile = { name: '', role: '', company: '', resume: '', jobDescription: '', notes: '' }
const ask = (mode: AskStart['mode'], prompt: string): AskStart => ({ id: 'x', mode, prompt, history: [] }) as AskStart

describe('typed answers carry the length the person asked for (MISC-01)', () => {
  it('adds an explicit exact-count line after the rail, outside the cached prefix', () => {
    const parts = buildSystemParts(ask('answer', 'Explain DNS in 2 sentences'), 'general', EMPTY_PROFILE, {}, [])
    expect(parts.volatile).toMatch(/exactly 2 sentences/i)
    expect(parts.cachedPrefix).not.toMatch(/exactly 2 sentences/i)
    expect(parts.volatile).not.toContain('Explain DNS')
  })

  it('adds no length line when none was asked, and none on live suggest or recap', () => {
    const plain = buildSystemParts(ask('answer', 'What is DNS?'), 'general', EMPTY_PROFILE, {}, [])
    expect(plain.volatile).not.toMatch(/exactly|at most/i)
    const suggest = buildSystemParts(ask('suggest', 'in 2 sentences'), 'meeting', EMPTY_PROFILE, {}, [])
    expect(suggest.volatile).toBe('')
  })

  it('applies to vision asks too', () => {
    const parts = buildSystemParts(ask('vision', 'what is on screen, 3 bullets'), 'general', EMPTY_PROFILE, {}, [])
    expect(parts.volatile).toMatch(/exactly 3 bullets/i)
  })
})
