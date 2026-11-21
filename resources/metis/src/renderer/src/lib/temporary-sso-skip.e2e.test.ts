/**
 * Temporary SSO skip must carry a named person through onboarding into the main workflow.
 * The Microsoft sign-in card is unchanged. The release blocker stays red while the switch is on.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { app } from 'electron'
import { requireAuth, authStatus, getGraphTokenOutcome } from '../../../main/auth'
import { getSettings, setSettings } from '../../../main/store'
import { applyTemporarySsoSkip } from '../../../main/temporary-sso-skip'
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

vi.mock('electron')
vi.mock('react', async (original) =>
  (await import('../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

function button(root: ReturnType<typeof mountComponent>, label: string): El {
  return root.one((el) => el.type === 'button' && textOf(el.props.children).includes(label), label)
}

/** Same refusal the transcript, note, and settings handlers use when the seat is not admitted. */
function assertAdmitted(action: string): void {
  if (!requireAuth()) throw new Error(`Not signed in. (${action})`)
}

describe('temporary SSO skip', () => {
  let userData: string
  const envKeys = ['AZURE_CLIENT_ID', 'AZURE_TENANT_ID', 'ASKTOTO_ALLOWED_DOMAIN', 'ASKTOTO_REQUIRE_AUTH']

  beforeEach(() => {
    userData = mkdtempSync(join(tmpdir(), 'metis-skip-e2e-'))
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) =>
      name === 'userData' ? userData : join(userData, name)
    )
    ;(app as { isPackaged?: boolean }).isPackaged = true
    for (const key of envKeys) delete process.env[key]
  })

  afterEach(() => {
    rmSync(userData, { recursive: true, force: true })
    for (const key of envKeys) delete process.env[key]
  })

  it('temporary SSO skip reaches the main app and core workflow', async () => {
    const signIn = vi.fn(async () => ({ ok: true as const, configured: true }))
    const wall = mountComponent(SignInWall, {
      status: { configured: true, signedIn: false, enforced: true, domain: 'mantu.com', orgLock: false },
      onSignIn: signIn,
      onSkip: (name: string) => applyTemporarySsoSkip(name)
    } as never)

    const name = wall.one((el) => el.type === 'input' && el.props['aria-label'] === 'Name', 'name field')
    expect(name.props.value).toBe('')
    expect(button(wall, 'Skip for now').props.disabled).toBe(true)
    expect(applyTemporarySsoSkip('')).toEqual({ ok: false, error: 'Name is required.' })
    expect(getSettings().profile.name).toBe('')
    expect(getSettings().profile.role).toBe('')
    expect(requireAuth()).toBe(false)

    name.props.onChange({ target: { value: 'Ada Example' } })
    await wall.settle()
    button(wall, 'Skip for now').props.onClick()
    await wall.settle()

    expect(signIn).not.toHaveBeenCalled()
    expect(getSettings().microsoftAuth).toBe('skipped')
    expect(getSettings().onboardingDone).toBe(false)
    expect(getSettings().profile.name).toBe('Ada Example')
    expect(getSettings().profile.role).toBe('')
    expect(authStatus().signedIn).toBe(false)
    expect(requireAuth()).toBe(true)
    await expect(getGraphTokenOutcome(['User.Read'])).resolves.toEqual({ ok: false, reason: 'not_configured' })

    const steps: OnboardingScene[] = ['hero']
    steps.push('problem', sceneAfterReveal(), sceneAfterAppearance(), sceneAfterSetup())
    steps.push(sceneAfterPersonalize(false, false))
    expect(steps[steps.length - 1]).toBe('ready')
    expect(
      canMarkOnboardingDone({
        scene: 'ready',
        asrReady: false,
        consent: false,
        operatorName: getSettings().profile.name
      })
    ).toBe(false)
    expect(
      canMarkOnboardingDone({ scene: 'ready', asrReady: false, consent: true, operatorName: '' })
    ).toBe(false)
    expect(
      canMarkOnboardingDone({
        scene: 'ready',
        asrReady: false,
        consent: true,
        operatorName: getSettings().profile.name
      })
    ).toBe(true)

    await persistOnboardingCompletion({
      settingsPatch: { recordingConsent: true, onboardingDone: true, onboardingDoneAt: 1 },
      patch: async (next) => {
        assertAdmitted('onboarding')
        setSettings(next)
        return getSettings() as never
      },
      onCompleted: () => undefined
    })
    expect(getSettings().onboardingDone).toBe(true)
    expect(getSettings().microsoftAuth).toBe('skipped')

    expect(() => assertAdmitted('listen')).not.toThrow()
    expect(() => assertAdmitted('transcript')).not.toThrow()
    expect(() => assertAdmitted('review')).not.toThrow()
    setSettings({ showLiveTranscript: true })
    expect(getSettings().showLiveTranscript).toBe(true)
    expect(signIn).not.toHaveBeenCalled()
  })
})
