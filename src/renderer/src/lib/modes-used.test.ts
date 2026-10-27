import { describe, expect, it } from 'vitest'
import { CONVERSATION_MODES, AskStartSchema } from '@shared/ipc'
import { createModesUsed, savedRecapMode } from './modes-used'

describe('modes used during a meeting', () => {
  it('lists the modes in order of first use, ids only, starting with the mode at meeting start', () => {
    const t = createModesUsed()
    t.note('sales', 100)
    t.note('interview', 100)
    t.note('sales', 100)
    t.note('negotiation', 100)
    expect(t.list('negotiation', 100)).toEqual(['sales', 'interview', 'negotiation'])
  })

  it('a meeting that never switched lists only its mode, and a new meeting starts its own list', () => {
    const t = createModesUsed()
    expect(t.list('sales', 100)).toEqual(['sales'])
    t.note('sales', 200)
    expect(t.list('sales', 200)).toEqual(['sales'])
    expect(t.list('sales', 100)).toEqual(['sales'])
  })

  it('a switch in a meeting first seen at the switch keeps the mode it was running in', () => {
    const t = createModesUsed()
    t.note('sales', 100)
    t.note('support', 200)
    expect(t.list('support', 200)).toEqual(['sales', 'support'])
  })
})

describe('the recap mode of a saved meeting', () => {
  it('is the meeting own built-in mode, the generic layout for a custom mode, nothing when unknown', () => {
    expect(savedRecapMode('sales')).toBe('sales')
    expect(savedRecapMode('my-custom-mode')).toBe('general')
    expect(savedRecapMode(undefined)).toBeUndefined()
    expect(savedRecapMode('')).toBeUndefined()
  })

  it('always produces a value the AskStart schema accepts', () => {
    for (const mode of [...CONVERSATION_MODES, 'custom', 'constructor']) {
      const recapMode = savedRecapMode(mode)
      expect(AskStartSchema.safeParse({ id: 'x', mode: 'recap', recapMode }).success).toBe(true)
    }
  })
})
