import type { PublicSettings } from '@shared/ipc'
import type { ConversationMode } from '@shared/ipc'
import type { OverlayLayout } from '@shared/overlay-chrome'
import type { OverlayPlacement } from '@shared/overlay-placement'

export function finishGuidedSetup(actions: {
  setMode: (mode: ConversationMode) => void
  setAppearance: (layout: OverlayLayout) => void
  setPlacement: (placement: OverlayPlacement) => void
  setGuided: (guided: boolean) => void
  setScene: (scene: 'ready') => void
}): void {
  const setup = recommendedOnboardingSetup()
  actions.setMode(setup.mode)
  actions.setAppearance(setup.overlayLayout)
  actions.setPlacement(setup.overlayPlacement)
  actions.setGuided(false)
  actions.setScene('ready')
}

/**
 * Set me up selects the product defaults and leaves consent and OS prompts to the person.
 * The coach stays on the right edge: placement remains the default top-center.
 * The speech model download stays the default download. This file does not change speech or coach code.
 */
export function recommendedOnboardingSetup(): {
  mode: ConversationMode
  overlayLayout: OverlayLayout
  overlayPlacement: OverlayPlacement
  recordingConsent: false
  requestsOsPermission: false
  speechDownload: 'default'
} {
  return {
    mode: 'general',
    overlayLayout: 'hide',
    overlayPlacement: 'top-center',
    recordingConsent: false,
    requestsOsPermission: false,
    speechDownload: 'default'
  }
}
