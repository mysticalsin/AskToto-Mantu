import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../../../test-helpers/module-source'

describe('Connect CLI placement', () => {
  it('onboarding setup and the AI settings tab host the one card', () => {
    const experience = readModuleSource(__dirname, '../../components/OnboardingExperience').text
    const ai = readModuleSource(__dirname, './AiSection').text
    const brain = readModuleSource(__dirname, './BrainConnectionsSection').text
    expect(experience).toContain('<AiConnectCard')
    expect(ai).toContain('<AiConnectCard')
    expect(brain).not.toContain('<AiConnectCard')
  })
})
