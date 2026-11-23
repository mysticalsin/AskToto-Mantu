/** Exclusive SSO onboarding: wall, close, skip, and which window is main. */

export const SIGN_IN_TO_ENABLE = 'Sign in to enable'

export type MicrosoftAuth = 'signedOut' | 'skipped' | 'signedIn'

export interface SignInWallFacts {
  configured?: boolean
  enforced?: boolean
  signedIn?: boolean
  microsoftAuth?: MicrosoftAuth
  /** Close left the wall for this launch. It does not sign the person in. */
  dismissed?: boolean
}

/** The exclusive sign-in wall stays up only for a signed-out seat that has not dismissed or skipped it. */
export function signInWallRequired(input: SignInWallFacts): boolean {
  if (input.dismissed || input.signedIn) return false
  if (input.microsoftAuth === 'skipped' || input.microsoftAuth === 'signedIn') return false
  return Boolean(input.configured || input.enforced)
}

/** Close always leaves the wall. It does not record a skip and it does not clear only the reset confirm. */
export function signInCloseAction(): { leaveWall: true; microsoftAuth: 'signedOut' } {
  return { leaveWall: true, microsoftAuth: 'signedOut' }
}

export function signInSkipAction(
  name: string
):
  | { ok: true; leaveWall: true; microsoftAuth: 'skipped'; name: string }
  | { ok: false; leaveWall: false; error: string } {
  const trimmed = name.trim()
  if (!trimmed) return { ok: false, leaveWall: false, error: 'Name is required.' }
  return { ok: true, leaveWall: true, microsoftAuth: 'skipped', name: trimmed }
}

export interface ExclusiveMainWindowFacts {
  exclusiveLive: boolean
  senderUrl: string
  topFrame: boolean
  senderContentsId: number
  hostWindowId: number | null
  registeredWindowId: number | null
  registeredContentsId: number | null
}

export type ExclusiveMainWindowBind = 'keep' | 'adopt'

/**
 * The fullscreen exclusive onboarding window is the main window.
 * A later overlay or a stale `win` must not keep denying its IPC.
 */
export function bindExclusiveMainWindow(input: ExclusiveMainWindowFacts): ExclusiveMainWindowBind {
  const exclusive =
    input.exclusiveLive &&
    input.topFrame &&
    input.senderUrl.includes('exclusiveOnboarding=1') &&
    input.hostWindowId !== null
  const already =
    exclusive && input.registeredWindowId === input.hostWindowId && input.registeredContentsId === input.senderContentsId
  if (!exclusive || already) return 'keep'
  return 'adopt'
}
