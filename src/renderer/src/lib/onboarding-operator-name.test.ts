import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { canContinueFromPersonalize, canMarkOnboardingDone } from './onboarding-flow'

describe('typing your name at setup is mandatory', () => {
  it('boundary: blank, whitespace, and digit-only names cannot finish setup', () => {
    for (const operatorName of ['', '   ', '123', 'A']) {
      const accepted = operatorName.trim() === 'A'
      expect(
        canMarkOnboardingDone({ scene: 'ready', asrReady: true, consent: true, operatorName }),
        JSON.stringify(operatorName)
      ).toBe(accepted)
    }
    expect(canMarkOnboardingDone({ scene: 'ready', asrReady: false, consent: true, operatorName: '  Ada  ' })).toBe(
      true
    )
    expect(canMarkOnboardingDone({ scene: 'ready', asrReady: true, consent: false, operatorName: 'Ada' })).toBe(false)
    expect(canMarkOnboardingDone({ scene: 'setup', asrReady: true, consent: true, operatorName: 'Ada' })).toBe(false)
  })

  it('the setup screen asks for the name and Ready receives it', () => {
    const experience = readFileSync(new URL('../components/OnboardingExperience.tsx', import.meta.url), 'utf8')
    expect(experience).toMatch(/OnboardingOperatorName/)
    expect(experience).toMatch(/canMarkOnboardingDone\(\{ scene, asrReady, consent, operatorName \}\)/)
  })

  it('the persona step Continue needs a typed name whether or not the consent box is ticked', () => {
    expect(canContinueFromPersonalize({ consent: true, operatorName: '' })).toBe(false)
    expect(canContinueFromPersonalize({ consent: true, operatorName: '   ' })).toBe(false)
    expect(canContinueFromPersonalize({ consent: true, operatorName: '42' })).toBe(false)
    expect(canContinueFromPersonalize({ consent: false, operatorName: 'Ada' })).toBe(false)
    expect(canContinueFromPersonalize({ consent: true, operatorName: 'Ada' })).toBe(true)
    const experience = readFileSync(new URL('../components/OnboardingExperience.tsx', import.meta.url), 'utf8')
    expect(experience).toMatch(/disabled=\{!canContinueFromPersonalize\(\{ consent, operatorName \}\)\}/)
  })
})
