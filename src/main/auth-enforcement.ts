import { app } from 'electron'
import { readFileSync } from 'node:fs'
import { url as inspectorUrl } from 'node:inspector'
import { join } from 'node:path'
import { policyText } from './policy-text'
import { readTrustedAdminManaged } from './win-security'

/** True when the admin-trusted machine-wide managed-config (the held-fd win32 read) sets `key: true`. */
export function adminFlag(key: 'requireAuth' | 'allowNoSso' | 'allowDebugSwitches'): boolean {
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
    const user = readFileSync(join(app.getPath('userData'), 'managed-config.json'), 'utf8')
    return JSON.parse(policyText(user))?.requireAuth === true
  } catch {
    return false // not present
  }
}

/**
 * F-01: may this install run with NO SSO configuration at all? A packaged build fails closed: an install
 * that never received its Entra config must not quietly become an unauthenticated, unattributed seat.
 * Unpackaged dev builds keep the single-user pass-through. A deliberate single-user install opts out with
 * machine-wide managed-config `{ "allowNoSso": true }`. Only the admin-trusted file counts: the per-user
 * managed-config is writable by the user it is meant to wall, and the renderer can write neither.
 *
 * ASKTOTO_ALLOW_NO_SSO=1 is for scripted harness launches only, so it counts only while the Node inspector is
 * live, the same rule as harnessIgnoresEmbeddedSso (auth-config.ts, PLATFORM-AC-22). The shipped binary keeps
 * EnableNodeCliInspectArguments off, so on an installed seat a user who sets the variable still meets the wall;
 * the release gate's throwaway copy (check-packaged-asr) runs with the inspector live and keeps its opt-out.
 */
export function noSsoAccessAllowed(): boolean {
  if (/^(1|true|yes)$/i.test(process.env.ASKTOTO_ALLOW_NO_SSO || '') && !!inspectorUrl()) return true
  return adminFlag('allowNoSso') || !app.isPackaged
}
