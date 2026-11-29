/** Exclusive SSO onboarding: the sign-in wall, and which window is main. */

export const SIGN_IN_TO_ENABLE = 'Sign in to enable'

export type MicrosoftAuth = 'signedOut' | 'skipped' | 'signedIn'

/** A stored skip is not a Microsoft session. Account surfaces name the gap and do not connect. */
export interface SkippedAccountSurface {
  label: typeof SIGN_IN_TO_ENABLE
  offerConnect: false
  callM365Connect: false
}

export function accountSurfaceForMicrosoftAuth(
  microsoftAuth: string | undefined
): SkippedAccountSurface | null {
  if (microsoftAuth !== 'skipped') return null
  return { label: SIGN_IN_TO_ENABLE, offerConnect: false, callM365Connect: false }
}

export interface SignInWallFacts {
  configured?: boolean
  enforced?: boolean
  signedIn?: boolean
  microsoftAuth?: MicrosoftAuth
  /** Ignored. A dismiss flag must not drop the wall. */
  dismissed?: boolean
}

/** The wall stays up for a signed-out seat whenever sign-in is configured or enforced. */
export function signInWallRequired(input: SignInWallFacts): boolean {
  if (input.signedIn === true) return false
  return Boolean(input.configured || input.enforced)
}

/**
 * Value of `toto.getSettings().profileName`. Wave-8 reads this field.
 * The stored name is profile.name. A blank name is null, not an empty string.
 */
export function profileNameFromSettings(settings: {
  profile?: { name?: string | null } | null
}): string | null {
  const raw = settings.profile?.name
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  return trimmed.length > 0 ? trimmed : null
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

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1'])

/**
 * The exclusive stage is this app's own renderer document.
 * `exclusiveOnboarding=1` on any other top-frame URL is not that window.
 */
export function isExclusiveOnboardingRendererUrl(senderUrl: string): boolean {
  let url: URL
  try {
    url = new URL(senderUrl)
  } catch {
    return false
  }
  if (url.searchParams.get('exclusiveOnboarding') !== '1') return false
  const path = url.pathname
  if (url.protocol === 'file:') return path.endsWith('/renderer/index.html')
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if ((url.protocol === 'http:' || url.protocol === 'https:') && LOOPBACK_HOSTS.has(host)) {
    return path === '/' || path === '/index.html' || path.endsWith('/renderer/index.html')
  }
  return false
}

/**
 * The fullscreen exclusive onboarding window is the main window.
 * A later overlay or a stale `win` must not keep denying its IPC.
 * An unfinished tour does not make every top frame that copies the query string into the main window.
 */
export function bindExclusiveMainWindow(input: ExclusiveMainWindowFacts): ExclusiveMainWindowBind {
  const exclusive =
    input.exclusiveLive &&
    input.topFrame &&
    isExclusiveOnboardingRendererUrl(input.senderUrl) &&
    input.hostWindowId !== null
  const already =
    exclusive &&
    input.registeredWindowId === input.hostWindowId &&
    input.registeredContentsId === input.senderContentsId
  if (!exclusive || already) return 'keep'
  return 'adopt'
}
