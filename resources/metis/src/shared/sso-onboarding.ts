/** Exclusive SSO onboarding: wall, close, skip, and which window is main. */

export const SIGN_IN_TO_ENABLE = 'Sign in to enable'

export type MicrosoftAuth = 'signedOut' | 'skipped' | 'signedIn'

/** After Skip, account surfaces explain the gap and do not start a Microsoft connection. */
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

/**
 * Settings write for a seat already stored as skipped. The display name is stored on profile.name.
 * Other profile fields stay. This does not finish onboarding and does not open Microsoft.
 */
export function skippedAuthSettingsPatch<T extends { name: string }>(
  profile: T,
  name: string
):
  | { ok: true; patch: { microsoftAuth: 'skipped'; profile: T } }
  | { ok: false; error: string } {
  const action = signInSkipAction(name)
  if (!action.ok) return { ok: false, error: action.error }
  return {
    ok: true,
    patch: {
      microsoftAuth: 'skipped',
      profile: { ...profile, name: action.name }
    }
  }
}

/** Ready's finish write. Nothing else may ride along while the seat is still signed out. */
export const SKIPPED_ONBOARDING_COMPLETION_KEYS = [
  'onboardingDone',
  'onboardingDoneAt',
  'recordingConsent',
  'mode'
] as const

/**
 * After Skip, requireAuth() is still false because there is no Microsoft session.
 * The Ready screen may persist only its own finish keys. A skipped seat is not signed in,
 * and this patch cannot change microsoftAuth, the profile, or any other setting.
 */
export function skippedSeatOnboardingCompletionPatch(
  microsoftAuth: string | undefined,
  patch: unknown
):
  | {
      ok: true
      patch: {
        onboardingDone: true
        onboardingDoneAt?: number
        recordingConsent?: boolean
        mode?: string
      }
    }
  | { ok: false } {
  if (microsoftAuth !== 'skipped') return { ok: false }
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) return { ok: false }
  const record = patch as Record<string, unknown>
  const keys = Object.keys(record)
  if (
    keys.length === 0 ||
    keys.some((key) => !(SKIPPED_ONBOARDING_COMPLETION_KEYS as readonly string[]).includes(key))
  ) {
    return { ok: false }
  }
  if (record.onboardingDone !== true) return { ok: false }
  const next: {
    onboardingDone: true
    onboardingDoneAt?: number
    recordingConsent?: boolean
    mode?: string
  } = { onboardingDone: true }
  if ('onboardingDoneAt' in record) {
    const at = record.onboardingDoneAt
    if (typeof at !== 'number' || !Number.isFinite(at) || at < 0) return { ok: false }
    next.onboardingDoneAt = at
  }
  if ('recordingConsent' in record) {
    if (typeof record.recordingConsent !== 'boolean') return { ok: false }
    next.recordingConsent = record.recordingConsent
  }
  if ('mode' in record) {
    const mode = record.mode
    if (typeof mode !== 'string' || mode.trim().length === 0 || mode.length > 60) return { ok: false }
    next.mode = mode
  }
  return { ok: true, patch: next }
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
    exclusive && input.registeredWindowId === input.hostWindowId && input.registeredContentsId === input.senderContentsId
  if (!exclusive || already) return 'keep'
  return 'adopt'
}
