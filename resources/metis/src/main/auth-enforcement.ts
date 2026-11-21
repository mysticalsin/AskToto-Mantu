import { app } from 'electron'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ALLOW_TEMP_SSO_SKIP } from '../shared/temporary-sso-skip'
import { readTrustedAdminManaged } from './win-security'

export { ALLOW_TEMP_SSO_SKIP }

/** True when the admin-trusted machine-wide managed-config (the held-fd win32 read) sets `key: true`. */
function adminFlag(key: 'requireAuth' | 'allowNoSso'): boolean {
  try {
    const admin = readTrustedAdminManaged()
    return !!admin && JSON.parse(admin)?.[key] === true
  } catch {
    return false // malformed admin content
  }
}

/** Org override: when set, privileged IPC is blocked until the user signs in, even if SSO is unconfigured. */
export function authEnforced(): boolean {
  if (/^(1|true|yes)$/i.test(process.env.ASKTOTO_REQUIRE_AUTH || '')) return true
  // Machine-wide managed-config can also force it: { "requireAuth": true }. The per-user file is read by
  // path since it carries no win32 trust boundary.
  if (adminFlag('requireAuth')) return true
  try {
    return JSON.parse(readFileSync(join(app.getPath('userData'), 'managed-config.json'), 'utf8'))?.requireAuth === true
  } catch {
    return false // not present
  }
}

/**
 * F-01: may this install run with NO SSO configuration at all? A packaged build fails closed — an install
 * that never received its Entra config must not quietly become an unauthenticated, unattributed seat.
 * Unpackaged dev builds keep the single-user pass-through. A deliberate single-user install opts out
 * only through machine-wide managed-config `{ "allowNoSso": true }` (an app opened from Finder or the
 * Start menu never sees shell env vars). ASKTOTO_ALLOW_NO_SSO and ASKTOTO_USERDATA do not bypass the
 * wall: QA isolation only relocates userData. The only in-app bypass is ALLOW_TEMP_SSO_SKIP, the
 * Skip for now button. Only the admin-trusted file counts: the per-user managed-config is writable
 * by the user it is meant to wall, and the renderer can write neither.
 */
/** Admin requireAuth or ASKTOTO_REQUIRE_AUTH. A configured tenant is decided by the caller. */
export function orgRequireAuthBeatsSkip(): boolean {
  if (/^(1|true|yes)$/i.test(process.env.ASKTOTO_REQUIRE_AUTH || '')) return true
  return adminFlag('requireAuth')
}

/** Skipped seats may use the app only while the temporary switch stays on. */
export function temporarySkipAdmits(microsoftAuth: string | undefined, enabled: boolean = ALLOW_TEMP_SSO_SKIP): boolean {
  return enabled && microsoftAuth === 'skipped'
}

export function noSsoAccessAllowed(): boolean {
  return adminFlag('allowNoSso') || !app.isPackaged
}
