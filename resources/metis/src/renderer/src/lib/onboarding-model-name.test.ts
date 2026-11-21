/**
 * Onboarding must not name the speech engine. Tony, 23:02 BRT: not even on the download step.
 */
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { HeroWelcome } from '../components/OnboardingWelcomeScene'
import { OnboardingDemoScene } from '../components/OnboardingDemoScene'
import { OnboardingAppearance } from '../components/OnboardingAppearance'
import { OnboardingInterviewScene } from '../components/OnboardingInterviewScene'
import { ActLicense } from '../components/OnboardingLicenseScene'
import { OnboardingSkip } from '../components/OnboardingSkip'
import { asrAssetsRowStatus, asrStatusWhileStillDownloading, IDLE_ASR_STATUS } from './onboarding-setup-rows'

const NAMED = /parakeet|nvidia|nemo|tdt/i

function surface(node: ReactNode): string {
  const html = renderToStaticMarkup(createElement('div', null, node))
  const attrs = [...html.matchAll(/\b(?:aria-label|alt|title|placeholder)="([^"]*)"/g)].map((match) => match[1])
  const text = html.replace(/<[^>]+>/g, ' ')
  return `${attrs.join('\n')}\n${text}`
}

describe('onboarding does not name the speech model', () => {
  it('renders every onboarding step with no parakeet, nvidia, nemo, or tdt text', () => {
    const steps: Record<string, string> = {
      welcome: surface(createElement(HeroWelcome, { onBegin: () => undefined })),
      example: surface(
        createElement(OnboardingDemoScene, {
          mode: 'general',
          onSetMode: () => undefined,
          onContinue: () => undefined
        })
      ),
      appearance: surface(
        createElement(OnboardingAppearance, {
          value: 'hide',
          locked: false,
          placement: 'top-center',
          placementLocked: false,
          onChange: () => undefined,
          onPlacementChange: () => undefined,
          onContinue: () => undefined
        })
      ),
      interview: surface(
        createElement(OnboardingInterviewScene, {
          initial: { status: 'in-progress', step: 0, answers: {}, drafts: [], createdIds: [] },
          onContinue: () => undefined
        })
      ),
      license: surface(
        createElement(ActLicense, {
          settings: { licenseServerUrl: '', licenseKey: '' } as never,
          onContinue: () => undefined
        })
      ),
      skip: surface(createElement(OnboardingSkip, { onConfirm: async () => 'refused' as const })),
      download: surface(
        createElement(
          'div',
          null,
          ['parakeet', 'whisper', 'apple'].map((engine) =>
            createElement(
              'p',
              { key: engine },
              asrAssetsRowStatus(
                { ready: true, status: 'ready', progress: 1, label: 'sherpa-onnx-nemo-parakeet-tdt' },
                engine as 'parakeet'
              ).detail,
              asrAssetsRowStatus(IDLE_ASR_STATUS, engine as 'parakeet').detail,
              asrAssetsRowStatus(asrStatusWhileStillDownloading(), engine as 'parakeet').detail
            )
          )
        )
      )
    }
    const hits = Object.entries(steps)
      .filter(([, text]) => NAMED.test(text))
      .map(([step]) => step)
    expect(hits, `Named the speech engine on: ${hits.join(', ')}`).toEqual([])
  })
})
