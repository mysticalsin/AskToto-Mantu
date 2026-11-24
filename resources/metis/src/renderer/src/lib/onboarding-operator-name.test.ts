import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { canMarkOnboardingDone, canSkipOnboarding } from './onboarding-flow'

describe('typing your name at setup is mandatory', () => {
  it('boundary: blank, whitespace, and digit-only names cannot finish or skip setup', () => {
    for (const operatorName of ['', '   ', '123', 'A']) {
      const accepted = operatorName.trim() === 'A'
      expect(
        canMarkOnboardingDone({ scene: 'ready', asrReady: true, consent: true, operatorName }),
        JSON.stringify(operatorName)
      ).toBe(accepted)
      expect(
        canSkipOnboarding({ scene: 'personalize', consent: true, operatorName }),
        JSON.stringify(operatorName)
      ).toBe(accepted)
    }
    expect(canMarkOnboardingDone({ scene: 'ready', asrReady: false, consent: true, operatorName: '  Ada  ' })).toBe(
      true
    )
    expect(canMarkOnboardingDone({ scene: 'ready', asrReady: true, consent: false, operatorName: 'Ada' })).toBe(false)
    expect(canMarkOnboardingDone({ scene: 'setup', asrReady: true, consent: true, operatorName: 'Ada' })).toBe(false)
    expect(canSkipOnboarding({ scene: 'setup', consent: true, operatorName: 'Ada' })).toBe(false)
    expect(canSkipOnboarding({ scene: 'interview', consent: false, operatorName: 'Ada' })).toBe(false)
  })

  it('the setup screen asks for the name and both finish paths receive it', () => {
    const experience = readFileSync(new URL('../components/OnboardingExperience.tsx', import.meta.url), 'utf8')
    expect(experience).toMatch(/OnboardingOperatorName/)
    expect(experience).toMatch(/canMarkOnboardingDone\(\{ scene, asrReady, consent, operatorName \}\)/)
    expect(experience).toMatch(/canSkipOnboarding\(\{ scene, consent, operatorName \}\)/)
  })
})
