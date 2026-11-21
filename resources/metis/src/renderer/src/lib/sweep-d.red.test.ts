/**
 * Sweep D red tests (Windows parity, copy, admin, unfinished UI).
 * They describe the contract and fail on preview-v5 7c1f3102.
 * Do not skip, xfail, or todo them. Do not loosen them to match the defect.
 */
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readText } from '../test-helpers/read-text'
import { DATA_DISCLOSURES, LEAVES_DEVICE_LABEL } from '@shared/data-disclosure'
import { ALLOW_TEMP_SSO_SKIP } from '@shared/temporary-sso-skip'
import { defaultSpeechDisclosure } from '../features/settings/speech-disclosure'

const ROOT = join(__dirname, '../../../..')
const src = (rel: string): string => readText(join(ROOT, rel), 'utf8')

describe('sweep D: the speech model name stays off onboarding', () => {
  it('the welcome step does not name Parakeet', () => {
    const welcome = src('src/renderer/src/components/OnboardingWelcomeScene.tsx')
    const shown = welcome.slice(welcome.indexOf('hero-tagline'), welcome.indexOf('onboard-cta'))
    expect(defaultSpeechDisclosure()).not.toMatch(/Parakeet/)
    expect(shown).not.toMatch(/Parakeet|defaultSpeechDisclosure/)
  })
})

describe('sweep D: user-facing punctuation and platform copy', () => {
  it('the sign-in page does not use an em dash', () => {
    const auth = src('src/main/auth.ts')
    const page = auth.slice(auth.indexOf('Signed in'), auth.indexOf('Signed in') + 60)
    expect(page).not.toMatch(/\u2014/)
  })

  it('privacy disclosure does not say the data stays on this Mac', () => {
    expect(LEAVES_DEVICE_LABEL.never).not.toMatch(/Mac/)
    const section = src('src/renderer/src/features/settings/DataDisclosureSection.tsx')
    expect(section).not.toMatch(/Leaves this Mac/)
  })

  it('the speech privacy row does not name Parakeet', () => {
    const audio = DATA_DISCLOSURES.find((row) => row.id === 'speech-audio')
    expect(audio?.leavesDeviceDetail ?? '').not.toMatch(/Parakeet/)
  })
})

describe('sweep D: a visible coach card is not a fixed sentence', () => {
  it('Next is not the placeholder sentence', () => {
    const sidecar = src('src/renderer/src/components/RightEdgeSidecar.tsx')
    const next = sidecar.slice(sidecar.indexOf('data-coach-next'), sidecar.indexOf('coach-edge-foot'))
    expect(next).not.toContain('A shorter next step lands after this one.')
  })
})

describe('sweep D: a temporary sign-in skip is not in the release', () => {
  it('ALLOW_TEMP_SSO_SKIP is off', () => {
    expect(ALLOW_TEMP_SSO_SKIP).toBe(false)
  })
})

describe('sweep D: a truncated privacy title still has a full name', () => {
  it('the truncated disclosure title has a title attribute', () => {
    const section = src('src/renderer/src/features/settings/DataDisclosureSection.tsx')
    const line = section.split('\n').find((row) => row.includes('truncate') && row.includes('row.title'))
    expect(line).toMatch(/title=/)
  })
})

describe('sweep D red file', () => {
  it('does not skip, xfail, or todo', () => {
    const self = readText(new URL(import.meta.url), 'utf8')
    expect(self).not.toMatch(/\b(?:it|test|describe)\.skip\b|\bxit\(|\bxdescribe\(|\bit\.todo\(|\.fails\(/)
  })
})
