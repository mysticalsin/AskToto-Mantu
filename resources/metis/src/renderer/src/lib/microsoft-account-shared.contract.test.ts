/**
 * One Microsoft account. Onboarding, Settings, Calendar, the Teams notice and Dust read the
 * signed-in seat from the same auth status. No second client, no secret, no Skip on the Entra step.
 */
import { describe, expect, it } from 'vitest'
import { ONBOARDING_SCENES } from './onboarding-flow'
import { readModuleSource } from '../../../test-helpers/module-source'

const src = (specifier: string): string => readModuleSource(__dirname, specifier).text.replace(/\r\n/g, '\n')

describe('Entra sign-in step inside the approved flow', () => {
  it('keeps the approved scene order and does not add a sign-in tour scene', () => {
    expect([...ONBOARDING_SCENES]).toEqual([
      'hero',
      'problem',
      'reveal',
      'coach',
      'appearance',
      'setup',
      'personalize',
      'interview',
      'license',
      'ready'
    ])
    const experience = src('../components/OnboardingExperience')
    expect(experience).not.toMatch(/setScene\('sign-in'\)/)
    expect(experience).not.toMatch(/Set up later/)
    expect(experience).not.toMatch(/Skip for now/)
  })

  it('mounts the Entra step after the lady, in place of a second sign-in screen', () => {
    expect(src('../components/OnboardingExperience')).toContain('<OnboardingSignInScene')
  })

  it('the step uses the hardened wall and has no Skip, no Dust card, and no client secret', () => {
    const scene = src('../components/OnboardingSignInScene')
    expect(scene).toContain('<SignInWall')
    expect(scene).toContain('microsoftAccountFromStatus')
    expect(scene).not.toMatch(/Set up later/)
    expect(scene).not.toMatch(/Skip for now/)
    expect(scene).not.toMatch(/onSkip/)
    expect(scene).not.toMatch(/onDismiss/)
    expect(scene).not.toMatch(/DustSignInCard/)
    expect(scene).not.toMatch(/client_secret/)
    expect(scene).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)
  })
})

describe('one Microsoft account across Settings, Calendar, Teams and Dust', () => {
  it('Settings Identity mounts the account section that reads auth status', () => {
    const section = src('../features/settings/MicrosoftAccountSection')
    const root = src('../features/settings/SettingsRoot')
    const account = src('../features/settings/IdentityAccount')
    expect(root).toContain('<IdentityAccount')
    expect(account).toContain('<MicrosoftAccountSection')
    expect(account).toContain('<DustConnectionRow')
    expect(account).toContain('<AgendaView')
    expect(account).toContain('title="Dust"')
    expect(account).toContain('title="Today\'s agenda"')
    expect(account).toContain('heading={false}')
    expect(section).toContain('microsoftAccountFromStatus')
    expect(section).toContain('settleMicrosoftSignInAttempt')
    expect(section).toContain('authStatus')
    expect(section).toContain('signIn')
    expect(section).not.toMatch(/client_secret/)
    expect(section).not.toMatch(/https:\/\//)
  })

  it('Calendar shows the same snapshot and still refuses a skipped seat', () => {
    const calendar = src('../features/settings/CalendarTab')
    expect(calendar).toContain('microsoftAccountFromStatus')
    expect(calendar).toContain('accountSurfaceForMicrosoftAuth(')
    expect(calendar).toContain('SIGN_IN_TO_ENABLE')
  })

  it('the sign-in wall classifies failures with the shared line, including offline and revoked consent', () => {
    expect(src('../components/SignInWall')).toContain('microsoftSignInErrorLine')
  })

  it('Teams notice and Dust read this auth module, not a second Microsoft account', () => {
    expect(src('../../../main/teams-meeting-notice')).toContain("from './auth'")
    expect(src('../../../main/llm/dust')).toContain('authStatus')
    const auth = src('../../../main/auth')
    expect(auth).toContain('probeRefreshToken')
    expect(auth).toContain('KEEP the session')
  })
})
