import { describe, expect, it } from 'vitest'
import { DEFAULT_MODE_PROMPTS } from '@shared/prompts'
import { CONVERSATION_MODES } from '@shared/ipc'
import { ONBOARDING_PERSONAS, personaVibe } from './persona-vibe'

describe('persona-vibe', () => {
  it('offers every built-in mode, so each role has a summary to demo', () => {
    expect(ONBOARDING_PERSONAS.map((p) => p.id).sort()).toEqual([...CONVERSATION_MODES].sort())
  })

  it('every persona resolves to a real, non-empty label and vibe, with no changes line', () => {
    for (const p of ONBOARDING_PERSONAS) {
      expect(p.label.length).toBeGreaterThan(0)
      expect(p.vibe.length).toBeGreaterThan(0)
      expect(p).not.toHaveProperty('changes')
    }
  })

  it('personaVibe resolves each real id and falls back to general for an unrecognized one', () => {
    expect(personaVibe('general').label).toBe('General')
    expect(personaVibe('sales').label).toBe('Sales')
    expect(personaVibe('recruiting').label).toBe('Interview')
    expect(personaVibe('meeting').id).toBe('meeting')
    expect(personaVibe('not-a-mode').id).toBe('general')
  })

  it('keeps five cards, the Cold call label, and folds retired ids', () => {
    expect(ONBOARDING_PERSONAS.map((p) => p.id)).toEqual([
      'general',
      'meeting',
      'sales',
      'cold-call',
      'interview'
    ])
    expect(personaVibe('cold-call').label).toBe('Cold call')
    expect(personaVibe('recruiting')).toMatchObject({ id: 'interview', label: 'Interview' })
    expect(personaVibe('negotiation')).toMatchObject({ id: 'sales', label: 'Sales' })
    expect(personaVibe('presentation')).toMatchObject({ id: 'meeting', label: 'Meeting' })
    expect(personaVibe('support')).toMatchObject({ id: 'general', label: 'General' })
    expect(personaVibe('  recruiting  ').label).toBe('Interview')
    expect(personaVibe('')).toMatchObject({ id: 'general', vibe: 'The sharp generalist' })
    expect(personaVibe('   ').id).toBe('general')
    expect(personaVibe('not-a-mode')).not.toHaveProperty('changes')
    for (const retired of ['recruiting', 'negotiation', 'presentation', 'support']) {
      expect(ONBOARDING_PERSONAS.some((p) => p.id === retired)).toBe(false)
    }
  })

  it('MQA-280: each changes line is backed by the real mode prompt', () => {
    const sales = DEFAULT_MODE_PROMPTS.sales
    expect(sales.toLowerCase()).toContain('objection')
    expect(sales.toLowerCase()).toContain('next step')
    expect(sales).toContain('Never concede for free')

    const interview = DEFAULT_MODE_PROMPTS.interview
    expect(interview).toContain('STAR')
    expect(interview.toLowerCase()).toContain('challenge')
    expect(interview.toLowerCase()).toContain('first person')

    expect(DEFAULT_MODE_PROMPTS.general.toLowerCase()).toContain('always-on copilot')
    expect(DEFAULT_MODE_PROMPTS.general.toLowerCase()).toContain('resolve the issue')
    expect(DEFAULT_MODE_PROMPTS.meeting.toLowerCase()).toContain('decisions')
    expect(DEFAULT_MODE_PROMPTS.meeting.toLowerCase()).toContain('audience')
    expect(DEFAULT_MODE_PROMPTS['cold-call'].toLowerCase()).toContain('objection')
    expect(DEFAULT_MODE_PROMPTS['cold-call'].toLowerCase()).toContain('booked meeting')
  })
})
