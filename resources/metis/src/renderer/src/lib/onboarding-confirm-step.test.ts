import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { PublicSettings } from '@shared/ipc'
import { signedInProfileStep } from '../components/OnboardingProfileConfirm'

const experience = readFileSync(join(__dirname, '../components/OnboardingExperience.tsx'), 'utf8')
const wall = readFileSync(join(__dirname, '../components/SignInWall.tsx'), 'utf8')

const profile = { name: 'Ada Example', role: 'Guide', company: '', resume: '', jobDescription: '', notes: '' }

describe('signed-in people always confirm the SSO name and title', () => {
  it('still shows the confirm step when the session name is already stored', () => {
    const step = signedInProfileStep({
      confirmed: false,
      setConfirmed: () => undefined,
      settings: { profile } as PublicSettings,
      accountName: 'Ada Example',
      signedIn: true,
      patch: async (next) => ({ profile, ...next }) as PublicSettings
    })
    expect(step).not.toBeNull()
  })

  it('close keeps the draft and does not mark onboarding done', () => {
    const v2 = experience.slice(experience.indexOf('export function OnboardingV2'))
    expect(v2).not.toMatch(/onClose: \(\) => void finish\(\{ recordingConsent: false/)
    const confirm = readFileSync(join(__dirname, '../components/OnboardingProfileConfirm.tsx'), 'utf8')
    expect(confirm).toMatch(/displayName\.trim\(\) \|\| name/)
    expect(experience).toMatch(/ALLOW_TEMP_SSO_SKIP \? <OnboardingClose bindEscape=\{false\}/)
    expect(experience).toMatch(/onDone=\{async \(\{ mode, recordingConsent, destination \}\) => \{/)
    expect(confirm).not.toMatch(/onboardingDone/)
  })
})

describe('sign-in close does something without skipping', () => {
  it('hides the window when the reset sheet is closed', () => {
    const dismiss = wall.slice(wall.indexOf('const dismiss'), wall.indexOf('const dismiss') + 280)
    expect(dismiss).toMatch(/hide\(/)
    expect(dismiss).not.toMatch(/skip\(/)
  })
})
