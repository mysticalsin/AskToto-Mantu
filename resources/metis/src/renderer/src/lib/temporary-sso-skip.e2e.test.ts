/**
 * Temporary SSO skip must carry a named person through the sign-in wall and the scene flow.
 * The store and auth effects live in the main-process test so this file does not import main.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { persistOnboardingCompletion } from './onboarding-completion'
import {
  canMarkOnboardingDone,
  sceneAfterAppearance,
  sceneAfterPersonalize,
  sceneAfterReveal,
  sceneAfterSetup,
  type OnboardingScene
} from './onboarding-flow'
import { SignInWall } from '../components/SignInWall'
import { mountComponent, textOf, type El } from '../test-helpers/hook-runtime'

vi.mock('react', async (original) =>
  (await import('../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

function button(root: ReturnType<typeof mountComponent>, label: string): El {
  return root.one((el) => el.type === 'button' && textOf(el.props.children).includes(label), label)
}

describe('temporary SSO skip on the sign-in wall', () => {
  afterEach(() => {
    vi.clearAllMocks()
  })

  it('asks for a name, then hands that name to skip without calling sign-in', async () => {
    const signIn = vi.fn(async () => ({ ok: true as const, configured: true }))
    const onSkip = vi.fn()
    const wall = mountComponent(SignInWall, {
      status: { configured: true, signedIn: false, enforced: true, domain: 'mantu.com', orgLock: false },
      onSignIn: signIn,
      allowSkip: true,
      onSkip
    } as never)

    const name = wall.one((el) => el.type === 'input' && el.props['aria-label'] === 'Name', 'name field')
    expect(name.props.value).toBe('')
    expect(button(wall, 'Skip for now').props.disabled).toBe(true)

    name.props.onChange({ target: { value: 'Ada Example' } })
    await wall.settle()
    button(wall, 'Skip for now').props.onClick()
    await wall.settle()

    expect(signIn).not.toHaveBeenCalled()
    expect(onSkip).toHaveBeenCalledWith('Ada Example')
  })

  it('reaches ready only after a name and recording consent, then saves completion', async () => {
    const steps: OnboardingScene[] = ['hero']
    steps.push('problem', sceneAfterReveal(), sceneAfterAppearance(), sceneAfterSetup())
    steps.push(sceneAfterPersonalize(false, false))
    expect(steps[steps.length - 1]).toBe('ready')
    expect(
      canMarkOnboardingDone({ scene: 'ready', asrReady: false, consent: false, operatorName: 'Ada Example' })
    ).toBe(false)
    expect(canMarkOnboardingDone({ scene: 'ready', asrReady: false, consent: true, operatorName: '' })).toBe(false)
    expect(
      canMarkOnboardingDone({ scene: 'ready', asrReady: false, consent: true, operatorName: 'Ada Example' })
    ).toBe(true)

    let saved = { recordingConsent: false, onboardingDone: false, onboardingDoneAt: 0 }
    await persistOnboardingCompletion({
      settingsPatch: { recordingConsent: true, onboardingDone: true, onboardingDoneAt: 1 },
      patch: async (next) => {
        saved = { ...saved, ...next }
        return saved as never
      },
      onCompleted: () => undefined
    })
    expect(saved.onboardingDone).toBe(true)
    expect(saved.recordingConsent).toBe(true)
  })
})
