/**
 * Exclusive-tour hops. Independently testable so JSX onClick handlers cannot drift.
 *
 * Feature 003 (owner 2026-11-19), four steps:
 *
 *   hero (Welcome) -> signin -> setup (microphone, screen, "Tell the room" consent) -> appearance (where Métis sits)
 *     -> [license, only if enabled] -> ready (Done)
 *
 * The story and scripted demo (problem -> reveal) are optional, behind Welcome's "Show me what Métis does", and rejoin
 * at signin. Personalize (mode cards) and the team interview are no longer steps; their code stays dormant. License
 * stays optional and OFF by default. Ready is the only finish. Skip setup (D-27, G56) is a control, not a scene: it is
 * offered only after the permissions step and only with consent, and it runs the same cleanup and save as Ready.
 */

export type OnboardingScene =
  | 'hero'
  | 'problem'
  | 'reveal'
  | 'setup'
  | 'personalize'
  | 'interview'
  | 'license'
  | 'appearance'
  | 'signin'
  | 'ready'

/** Ready Get started is the only path that may persist onboardingDone. */
export function canMarkOnboardingDone(input: {
  scene: OnboardingScene | string
  asrReady: boolean
  consent: boolean
}): boolean {
  // P0 nuclear: ASR readiness is informational — never block finishing onboarding.
  return input.scene === 'ready' && input.consent
}

/** Welcome's Next goes straight to Sign in; the story and demo are behind "Show me what Métis does". */
export function sceneAfterHero(): OnboardingScene {
  return 'signin'
}

/** The optional demo rejoins the four steps at Sign in. */
export function sceneAfterReveal(): OnboardingScene {
  return 'signin'
}

/** Sign in (done or "Set up later") lands on Your setup. */
export function sceneAfterSignIn(): OnboardingScene {
  return 'setup'
}

/** setup's Continue (needs the "Tell the room" consent) lands on where Métis sits. */
export function sceneAfterSetup(): OnboardingScene {
  return 'appearance'
}

/** Appearance is the last step: license only when the self-hosted gate is on, otherwise Done. */
export function sceneAfterAppearance(licenseGateEnabled?: boolean | null): OnboardingScene {
  return licenseGateEnabled ? 'license' : 'ready'
}

/** personalize's Continue: the role interview when it is available (signed in, partition open), then
 *  license only when the self-hosted gate is on, otherwise Ready. */
export function sceneAfterPersonalize(
  licenseGateEnabled: boolean | null | undefined,
  interviewAvailable = false
): OnboardingScene {
  if (interviewAvailable) return 'interview'
  return licenseGateEnabled ? 'license' : 'ready'
}

/** The interview's Continue (or Not now): license when the gate is on, otherwise Ready. */
export function sceneAfterInterview(licenseGateEnabled: boolean | null | undefined): OnboardingScene {
  return licenseGateEnabled ? 'license' : 'ready'
}

/** Scenes that may show Skip setup: everything after the permissions step, before Ready. */
export const SKIPPABLE_SCENES: readonly OnboardingScene[] = ['appearance', 'personalize', 'interview', 'license']

/** Skip needs consent too: recordingConsent has no runtime gate, so skip must never persist without it. */
export function canSkipOnboarding(input: { scene: OnboardingScene | string; consent: boolean }): boolean {
  return input.consent && (SKIPPABLE_SCENES as readonly string[]).includes(input.scene)
}

/** license's Continue lands on Ready. */
export function sceneAfterLicense(): OnboardingScene {
  return 'ready'
}
