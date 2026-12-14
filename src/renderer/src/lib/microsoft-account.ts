import type { AuthStatus, SignInResult } from '@shared/ipc'

/** Shown when signIn() succeeds only because this device has no Microsoft app registration yet. */
export const MICROSOFT_SIGN_IN_NOT_CONFIGURED =
  "Microsoft sign-in isn't set up on this device yet. " +
  "Add your organization's IDs in Settings → Calendar, or contact your admin."

export interface MicrosoftAccountSnapshot {
  configured: boolean
  enforced: boolean
  signedIn: boolean
  email: string
  domain: string
  /** True when Settings and onboarding should offer this Microsoft seat. */
  visible: boolean
}

/** The one signed-in Microsoft seat. Every surface reads this, not a private copy of the email. */
export function microsoftAccountFromStatus(
  status: Pick<AuthStatus, 'configured' | 'signedIn' | 'enforced' | 'email' | 'domain'> | null
): MicrosoftAccountSnapshot | null {
  if (!status) return null
  const configured = status.configured === true
  const enforced = status.enforced === true
  const signedIn = status.signedIn === true
  const email = typeof status.email === 'string' ? status.email : ''
  const domain = typeof status.domain === 'string' ? status.domain : ''
  return {
    configured,
    enforced,
    signedIn,
    email,
    domain,
    visible: configured || enforced || signedIn
  }
}

export type EntraSignInKind = 'hidden' | 'needed' | 'done'

/** First-run Microsoft step. Hidden when the device has no Entra app. Done once the shared seat is signed in. */
export function entraSignInKind(
  auth: Pick<AuthStatus, 'configured' | 'signedIn' | 'enforced'> | null
): EntraSignInKind {
  if (!auth) return 'hidden'
  if (auth.signedIn === true) return 'done'
  if (auth.configured === true || auth.enforced === true) return 'needed'
  return 'hidden'
}

/**
 * One friendly line for a raw Entra error. Organization and domain sentences stay specific.
 * Cancellation, revoked consent and offline stay distinct so a failure is not reported as success.
 */
export function microsoftSignInErrorLine(raw: string, domain: string | undefined): string {
  const text = raw.trim()
  const e = text.toLowerCase()
  if (!e) return 'Sign-in failed.'
  if (/outside your organization/.test(e)) {
    const partOf = domain ? `@${domain}` : 'your organization'
    const pick = domain ? `@${domain}` : 'organization'
    return `That account isn't part of ${partOf}. Pick your ${pick} work account in the browser.`
  }
  if (/use your @/.test(e)) return text
  if (/aadsts50105|not assigned|not authorized|unauthorized|not granted access/.test(e)) {
    return "Your account isn't authorized for Métis yet. Ask your IT admin or the Mantu AI team to grant access, then try again."
  }
  if (/consent_required|aadsts65001|revoked consent/.test(e)) {
    return 'Microsoft consent is missing or was revoked. Sign in again to grant it.'
  }
  if (/timed out|timeout/.test(e)) return 'The sign-in window timed out or was closed. Click to try again.'
  if (/no authorization code|cancel|denied|access_denied/.test(e)) {
    return 'Sign-in was cancelled before it finished. Click to try again.'
  }
  const offline = /network|failed to fetch|fetch failed|enotfound|econnrefused|getaddrinfo|offline|dns|socket/
  if (offline.test(e) || /network_error/.test(e)) {
    return 'Could not reach Microsoft. Check your connection and try again.'
  }
  if (/invalid state/.test(e)) return "Sign-in couldn't be verified for security. Try again."
  return text
}

export interface MicrosoftSignInAttempt {
  id: number
  busy: boolean
  error: string | null
}

export function idleMicrosoftSignInAttempt(): MicrosoftSignInAttempt {
  return { id: 0, busy: false, error: null }
}

export function beginMicrosoftSignInAttempt(current: MicrosoftSignInAttempt): MicrosoftSignInAttempt {
  return { id: current.id + 1, busy: true, error: null }
}

/** Bumps the attempt so a result that belongs to the cancelled browser flow cannot land. */
export function cancelMicrosoftSignInAttempt(current: MicrosoftSignInAttempt): MicrosoftSignInAttempt {
  return { id: current.id + 1, busy: false, error: null }
}

/** Applies a sign-in result only when it belongs to the attempt still on screen. */
export function settleMicrosoftSignInAttempt(
  current: MicrosoftSignInAttempt,
  id: number,
  result: SignInResult,
  domain: string | undefined
): MicrosoftSignInAttempt | null {
  if (id !== current.id) return null
  if (!result.ok) {
    return { id, busy: false, error: microsoftSignInErrorLine(result.error || 'Sign-in failed.', domain) }
  }
  if (result.configured === false) return { id, busy: false, error: MICROSOFT_SIGN_IN_NOT_CONFIGURED }
  return { id, busy: false, error: null }
}

export function thrownSignInResult(error: unknown): SignInResult {
  return { ok: false, configured: true, error: error instanceof Error ? error.message : 'Sign-in failed.' }
}
