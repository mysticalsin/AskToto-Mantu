import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { AuthStatus } from '@shared/ipc'
import { OnboardingClose } from '../components/OnboardingClose'
import { MiniToggle } from '../components/OnboardingMiniToggle'
import { OnboardingProfileConfirm } from '../components/OnboardingProfileConfirm'
import { OnboardingSetMeUp } from '../components/OnboardingSetMeUp'
import { OnboardingSkip } from '../components/OnboardingSkip'
import { HeroWelcome } from '../components/OnboardingWelcomeScene'
import { SignInWall } from '../components/SignInWall'
import { onboardingSpeechLine } from './onboarding-setup-rows'

const FORBIDDEN = /parakeet|huggingface|nvidia|whisper/i

function html(node: ReactElement): string {
  return renderToStaticMarkup(node)
}

describe('onboarding renders never name a speech engine', () => {
  const renders = [
    html(createElement(HeroWelcome, { onBegin: () => undefined })),
    html(createElement(OnboardingProfileConfirm, { name: 'Ada Example', title: 'Guide', onSave: () => undefined })),
    html(
      createElement(SignInWall, {
        status: { configured: true, signedIn: false, enforced: true, domain: 'example.com' } as AuthStatus,
        onSignIn: async () => ({ ok: false, configured: true })
      })
    ),
    html(createElement(OnboardingClose, { onClose: () => undefined })),
    html(createElement(OnboardingSkip, { onConfirm: async () => 'stay' as never })),
    html(createElement(OnboardingSetMeUp, { onFinished: () => undefined })),
    html(createElement(MiniToggle, { on: false, onChange: () => undefined, label: 'Screen questions' }))
  ]

  it('scans every onboarding render for engine names and the download host', () => {
    for (const markup of renders) {
      expect(markup).not.toMatch(FORBIDDEN)
    }
    expect(renders[0]).not.toMatch(/speech model/i)
  })

  it('puts a required download on the generic step as a speech model', () => {
    const line = onboardingSpeechLine('loading', 'Parakeet downloads from huggingface.co (640 MB)')
    expect(line).toMatch(/speech model/i)
    expect(line).not.toMatch(FORBIDDEN)
    expect(line).not.toMatch(/NVIDIA/)
  })
})
