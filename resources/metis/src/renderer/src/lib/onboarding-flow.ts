/**
 * Exclusive-tour hops. Independently testable so JSX onClick handlers cannot drift.
 * Contract: docs/design/ONBOARDING-FLOW.md (Tony 11:52–11:53pm Totos-Mac).
 *
 *   hero -> problem -> reveal -> coach -> appearance -> setup -> personalize -> [interview, signed in]
 *     -> [license, only if enabled] -> ready
 *
 * Appearance (Hidden, Pill, or Bar, always at the top) sits right after the demo, then Your setup, then
 * personalize. License stays optional and OFF by default. Ready is the only finish.
 * There is no skip scene and no Skip control anywhere (owner decision 2026-11-24): Ready is the only finish.
 */

/** Every scene, in tour order. The type is derived from this list, so a new scene must be added here,
 *  and everything keyed off it (the KineticGrid bed) picks the new scene up on its own. */
export const ONBOARDING_SCENES = [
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
] as const

export type OnboardingScene = (typeof ONBOARDING_SCENES)[number]

/** A typed name contains a letter. Blank, whitespace, and digit-only values are not a name. */
export function operatorNameIsTyped(name: string | null | undefined): boolean {
  const trimmed = name?.trim() ?? ''
  return trimmed.length > 0 && /[\p{L}]/u.test(trimmed)
}

/** The persona step's Continue: the typed name is mandatory on its own, and the recording-consent box is also required. */
export function canContinueFromPersonalize(input: { consent: boolean; operatorName?: string | null }): boolean {
  return input.consent && operatorNameIsTyped(input.operatorName)
}

/** Ready Get started is the only path that may persist onboardingDone, and only after a typed name. */
export function canMarkOnboardingDone(input: {
  scene: OnboardingScene | string
  asrReady: boolean
  consent: boolean
  operatorName?: string | null
}): boolean {
  // P0 nuclear: ASR readiness is informational. Finishing still requires consent and a typed name.
  return input.scene === 'ready' && input.consent && operatorNameIsTyped(input.operatorName)
}

/**
 * The lady's Next. Microsoft sign-in, when it is still required, is the next screen.
 * Otherwise the tour continues at the problem scene. This is not a scene reorder:
 * hero stays first, and sign-in is not a tour scene.
 */
export function screenAfterLadyNext(signInRequired: boolean): 'sign-in' | 'problem' {
  return signInRequired ? 'sign-in' : 'problem'
}

/** Demo Continue: one short Coach screen (off unless turned on), then ask where Métis lives. */
export function sceneAfterReveal(): OnboardingScene {
  return 'coach'
}

/** Coach Continue lands on Appearance. */
export function sceneAfterCoach(): OnboardingScene {
  return 'appearance'
}

/** Only "Turn on now" switches the coach on; the default and "Turn on later" leave it off. */
export type CoachChoice = 'later' | 'now'
export function coachSettingsPatch(choice: CoachChoice): { liveCoach: true } | null {
  return choice === 'now' ? { liveCoach: true } : null
}

/** Appearance Continue lands on Your setup. */
export function sceneAfterAppearance(): OnboardingScene {
  return 'setup'
}

/** setup's Continue always lands on personalize. License (when enabled) sits after personalize. */
export function sceneAfterSetup(): OnboardingScene {
  return 'personalize'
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

const OPERATOR_NAME_SCENES: ReadonlySet<string> = new Set(['personalize', 'license', 'ready'])

/** The name is asked once, on personalize. The interview does not ask it again. */
export function showsOperatorNameField(scene: string): boolean {
  return OPERATOR_NAME_SCENES.has(scene)
}

/** license's Continue lands on Ready. */
export function sceneAfterLicense(): OnboardingScene {
  return 'ready'
}

/** Where the onboarding setup row says the private brain lives. */
export function onboardingBrainHome(platform: 'mac' | 'windows' | 'linux'): string {
  if (platform === 'windows') return 'stays on this PC'
  if (platform === 'linux') return 'stays on this computer'
  return 'stays on this Mac'
}
