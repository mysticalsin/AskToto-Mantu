import { describe, expect, it } from 'vitest'
import { dustSectionTitle } from './DustSetup'

describe('Dust card title', () => {
  it('does not say the agents are yours before Dust is connected', () => {
    expect(dustSectionTitle(false, false)).toBe('Dust CLI')
    expect(dustSectionTitle(true, false)).toBe('Dust CLI')
    expect(dustSectionTitle(false, false)).not.toContain('agents')
  })

  it('names the agents once a workspace is connected', () => {
    expect(dustSectionTitle(false, true)).toBe('Dust CLI · Your agents')
    expect(dustSectionTitle(true, true)).toBe('Dust CLI · Your agents (active)')
  })
})
