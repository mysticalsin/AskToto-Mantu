/** Release builds keep the temporary SSO skip off. Tony t826u. */
export const ALLOW_TEMP_SSO_SKIP = false

export interface SignInWallInput {
  allowTempSkip: boolean
  microsoftAuth?: string
  configured?: boolean
  enforced?: boolean
  signedIn?: boolean
  /** Admin requireAuth, ASKTOTO_REQUIRE_AUTH, a configured tenant, or a sticky sign-in. */
  orgLock?: boolean
}

/** The sign-in wall stays up. A temporary skip does not beat an org lock, and it does nothing once the flag is off. */
export function signInWallRequired(input: SignInWallInput): boolean {
  const orgBeats = input.orgLock === true || input.configured === true
  const skipAdmitted = input.allowTempSkip && input.microsoftAuth === 'skipped' && !orgBeats
  if (skipAdmitted) return false
  return Boolean((input.configured || input.enforced) && !input.signedIn)
}

export function appSignInBlocked(
  demo: boolean,
  auth: { configured?: boolean; enforced?: boolean; signedIn?: boolean; orgLock?: boolean } | null,
  microsoftAuth?: string
): boolean {
  if (demo) return false
  if (!auth) return true
  return signInWallRequired(skipWallInput(microsoftAuth, auth))
}
export function skipWallInput(
  microsoftAuth: string | undefined,
  status: { configured?: boolean; enforced?: boolean; signedIn?: boolean; orgLock?: boolean } | null
): SignInWallInput {
  return {
    allowTempSkip: ALLOW_TEMP_SSO_SKIP,
    microsoftAuth,
    configured: status?.configured,
    enforced: status?.enforced,
    signedIn: status?.signedIn,
    orgLock: status?.orgLock
  }
}
