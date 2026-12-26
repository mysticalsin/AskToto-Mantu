import { describe, it, expect } from 'vitest'
import { buildSystem } from './personas'
import { ANSWER_FIRST_RAIL } from '@shared/answer-first'
import type { AskStart, Profile } from '@shared/ipc'

const EMPTY_PROFILE: Profile = { name: '', role: '', company: '', resume: '', jobDescription: '', notes: '' }
const req = (mode: AskStart['mode']): AskStart => ({ id: 'x', mode, prompt: 'hello', history: [] }) as AskStart

describe('buildSystem — multilingual language policy', () => {
  it('suggest (live assist) mirrors the speaker’s language', () => {
    const s = buildSystem(req('suggest'), 'meeting', EMPTY_PROFILE, {}, [], 'French')
    expect(s).toMatch(/same language the other person is speaking/i)
  })

  it('recap (final summary) uses the selected output language', () => {
    const s = buildSystem(req('recap'), 'meeting', EMPTY_PROFILE, {}, [], 'French')
    expect(s).toMatch(/respond in French/i)
  })

  it('answer uses the selected output language', () => {
    const s = buildSystem(req('answer'), 'general', EMPTY_PROFILE, {}, [], 'Spanish')
    expect(s).toMatch(/respond in Spanish/i)
  })

  it("'auto' stays in the spoken language(s) and does not translate away", () => {
    const s = buildSystem(req('answer'), 'general', EMPTY_PROFILE, {}, [], 'auto')
    expect(s).toMatch(/spoken language/i)
    expect(s).toMatch(/do not translate unless asked/i)
  })

  it('recap auto keeps spoken language(s) including mixed meetings', () => {
    const s = buildSystem(req('recap'), 'meeting', EMPTY_PROFILE, {}, [], 'auto')
    expect(s).toMatch(/spoken language\(s\) of the transcript/i)
    expect(s).toMatch(/do not translate unless the user explicitly asked/i)
  })
})

describe('buildSystem — grounding & trust', () => {
  it('appends the grounding rail to answer + vision, not to the proactive suggest line', () => {
    expect(buildSystem(req('answer'), 'general', EMPTY_PROFILE, {}, [])).toContain('GROUNDING & HONESTY')
    expect(buildSystem(req('vision'), 'general', EMPTY_PROFILE, {}, [])).toContain('GROUNDING & HONESTY')
    expect(buildSystem(req('suggest'), 'meeting', EMPTY_PROFILE, {}, [])).not.toContain('GROUNDING & HONESTY')
  })

  it('appends ANSWER FIRST on typed/screen asks and never on suggest, recap, or summary', () => {
    expect(buildSystem(req('answer'), 'general', EMPTY_PROFILE, {}, [])).toContain('ANSWER FIRST')
    expect(buildSystem(req('vision'), 'general', EMPTY_PROFILE, {}, [])).toContain('ANSWER FIRST')
    expect(buildSystem(req('suggest'), 'meeting', EMPTY_PROFILE, {}, [])).not.toContain('ANSWER FIRST')
    expect(buildSystem(req('recap'), 'general', EMPTY_PROFILE, {}, [])).not.toContain('ANSWER FIRST')
    expect(buildSystem(req('summary'), 'general', EMPTY_PROFILE, {}, [])).not.toContain('ANSWER FIRST')
    expect(ANSWER_FIRST_RAIL).not.toMatch(/—/)
  })

  it('leads untrusted modes with the injection guard; a plain typed answer has none', () => {
    expect(buildSystem(req('suggest'), 'meeting', EMPTY_PROFILE, {}, [])).toContain('SECURITY:')
    expect(buildSystem(req('vision'), 'general', EMPTY_PROFILE, {}, [])).toContain('SECURITY:')
    expect(buildSystem(req('answer'), 'general', EMPTY_PROFILE, {}, [])).not.toContain('SECURITY:')
  })

  it('includes the user profile for self-performing modes, not neutral observer modes', () => {
    const p: Profile = { name: 'Tony', role: 'Chief of Staff', company: '', resume: '', jobDescription: '', notes: '' }
    expect(buildSystem(req('answer'), 'interview', p, {}, [])).toContain('Chief of Staff')
    expect(buildSystem(req('answer'), 'general', p, {}, [])).not.toContain('Chief of Staff')
  })

  it('summary / recap use their dedicated prompts and skip the grounding rail', () => {
    const summary = buildSystem(req('summary'), 'general', EMPTY_PROFILE, {}, [])
    expect(summary).toContain('You are Métis producing a General recap') // same layout as the recap (mode switch)
    const recap = buildSystem(req('recap'), 'general', EMPTY_PROFILE, {}, [])
    expect(recap).toContain('You are Métis producing a General recap')
    expect(recap).toContain('## Overview:')
    expect(summary).not.toContain('GROUNDING & HONESTY')
  })

  it('recap uses the chosen role layout, not one skeleton plus MODE FOCUS', () => {
    const salesRecap = buildSystem(req('recap'), 'sales', EMPTY_PROFILE, {}, [])
    expect(salesRecap).toContain('What the seller must know')
    expect(salesRecap).toMatch(/buying signals/i)
    expect(salesRecap).not.toContain('MODE FOCUS')

    const generalRecap = buildSystem(req('recap'), 'general', EMPTY_PROFILE, {}, [])
    expect(generalRecap).not.toContain('MODE FOCUS')
    expect(generalRecap).toContain('## Overview:')

    const customRecap = buildSystem(req('recap'), 'my-custom-mode', EMPTY_PROFILE, {}, [])
    expect(customRecap).not.toContain('MODE FOCUS')
    expect(customRecap).toContain('detailed post-meeting document')
  })
})

describe('buildSystem: the format rules come last on a typed ask', () => {
  it('FORMAT follows the locked caveman register, so a requested table or code block wins over "no tables"', () => {
    const s = buildSystem(req('answer'), 'general', EMPTY_PROFILE, {}, [], 'auto', 'auto', undefined, 'full')
    const caveman = s.indexOf('Respond terse like smart caveman')
    expect(caveman).toBeGreaterThan(-1)
    expect(s.indexOf('FORMAT:')).toBeGreaterThan(caveman)
    expect(s).toContain('real markdown table')
  })

  it('live suggest does not get the typed format block', () => {
    expect(buildSystem(req('suggest'), 'meeting', EMPTY_PROFILE, {}, [])).not.toContain('real markdown table')
  })
})
