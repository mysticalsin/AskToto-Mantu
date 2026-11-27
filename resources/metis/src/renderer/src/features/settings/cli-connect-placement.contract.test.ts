import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../../../test-helpers/module-source'

describe('Connect CLI placement', () => {
  it('onboarding setup and Settings Connections host the one card', () => {
    const experience = readModuleSource(__dirname, '../../components/OnboardingExperience').text
    const tab = readModuleSource(__dirname, './IntelligenceTab').text
    const connections = tab.slice(tab.indexOf('title="Connections"'))
    expect(experience).toContain('<AiConnectCard')
    expect(connections).toContain('<AiConnectCard')
    expect(connections.indexOf('<AiConnectCard')).toBeGreaterThan(-1)
    expect(connections.indexOf('<AiConnectCard')).toBeLessThan(connections.indexOf('<DustConnectionRow'))
  })
})
