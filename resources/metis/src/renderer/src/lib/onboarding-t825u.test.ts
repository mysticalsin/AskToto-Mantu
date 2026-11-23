/**
 * t825u: confirm the signed-in name and title, Set me up walks the recommended setup,
 * and the top-left close does not bypass sign-in.
 */
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { readText } from '../test-helpers/read-text'
import { OnboardingProfileConfirm } from '../components/OnboardingProfileConfirm'
import { SignInWall } from '../components/SignInWall'
import { mountComponent, textOf, type El } from '../test-helpers/hook-runtime'
import { ALLOW_TEMP_SSO_SKIP } from '@shared/temporary-sso-skip'
import { ssoProfileDraft } from './onboarding-profile-confirm'
import { recommendedOnboardingSetup } from './onboarding-set-me-up'

vi.mock('react', async (original) =>
  (await import('../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const ROOT = join(__dirname, '../../../..')
const src = (rel: string): string => readText(join(ROOT, rel), 'utf8')

function button(root: ReturnType<typeof mountComponent>, label: string): El {
  return root.one((el) => el.type === 'button' && textOf(el.props.children).includes(label), label)
}

describe('t825u name and title', () => {
  it('prefills the account name and leaves job title empty when Graph has no title source', () => {
    expect(ssoProfileDraft({ accountName: 'Ada Example' })).toEqual({ name: 'Ada Example', role: '' })
    expect(ssoProfileDraft({ accountName: 'Ada Example', jobTitle: 'Guide' })).toEqual({
      name: 'Ada Example',
      role: 'Guide'
    })
    const host = src('src/renderer/src/components/OnboardingProfileConfirm.tsx')
    const experience = src('src/renderer/src/components/OnboardingExperience.tsx')
    expect(host + experience).toMatch(/aria-label="Your name"/)
    expect(host + experience).toMatch(/aria-label="Job title"/)
  })
})

describe('t825u Set me up', () => {
  it('walks to the finished screen with the recommended options and does not grant consent', () => {
    const setup = recommendedOnboardingSetup()
    expect(setup.mode).toBe('general')
    expect(setup.overlayLayout).toBe('hide')
    expect(setup.overlayPlacement).toBe('top-center')
    expect(setup.recordingConsent).toBe(false)
    expect(setup.requestsOsPermission).toBe(false)
    expect(setup.speechDownload).toBe('default')
    const demo = src('src/renderer/src/components/OnboardingDemoScene.tsx')
    const at = demo.indexOf('Set me up')
    const button = demo.slice(demo.lastIndexOf('<button', at), at)
    expect(button).toContain('onSetMeUp')
    expect(button).not.toContain('onContinue')
  })
})

describe('the confirm field receives the Graph title', () => {
  it('fills the job title when it arrives after the first paint', async () => {
    const step = mountComponent(OnboardingProfileConfirm, { name: 'Ada Example', title: '', onSave: () => undefined })
    await step.settle()
    step.update({ title: 'VP & Head' })
    await step.settle()
    const title = step.one((el) => el.type === 'input' && el.props['aria-label'] === 'Job title', 'title')
    expect(title.props.value).toBe('VP & Head')
  })
})

describe('t825u close', () => {
  it('labels the close control and keeps a signed-out person on the wall when skip is off', async () => {
    const experience = src('src/renderer/src/components/OnboardingExperience.tsx')
    const closeSrc = src('src/renderer/src/components/OnboardingClose.tsx')
    expect(experience).toContain('<OnboardingClose')
    expect(closeSrc).toMatch(/aria-label="Close onboarding"/)
    expect(closeSrc).toMatch(/Escape/)
    const skipped = vi.fn()
    const wall = mountComponent(SignInWall, {
      status: { configured: true, signedIn: false, enforced: true, domain: 'example.com' },
      onSignIn: async () => ({ ok: false, configured: true }),
      allowSkip: false,
      onSkip: skipped
    } as never)
    expect(wall.all().some((el) => el.props['aria-label'] === 'Close onboarding')).toBe(false)
    expect(skipped).not.toHaveBeenCalled()
    const admitted = mountComponent(SignInWall, {
      status: { configured: true, signedIn: false, enforced: true, domain: 'example.com', orgLock: false },
      onSignIn: async () => ({ ok: false, configured: true }),
      allowSkip: true,
      onSkip: skipped
    } as never)
    const named = admitted.one((el) => el.type === 'input' && el.props['aria-label'] === 'Name', 'name')
    named.props.onChange({ target: { value: 'Ada Example' } })
    await admitted.settle()
    admitted.one((el) => el.type === 'button' && el.props['aria-label'] === 'Close onboarding', 'close').props.onClick()
    expect(skipped).not.toHaveBeenCalled()
    const wallSrc = src('src/renderer/src/components/SignInWall.tsx')
    const escape = wallSrc.slice(wallSrc.indexOf("event.key === 'Escape'"), wallSrc.indexOf("event.key === 'Escape'") + 80)
    expect(escape).not.toMatch(/skip\(/)
    expect(ALLOW_TEMP_SSO_SKIP).toBe(false)
  })
})
