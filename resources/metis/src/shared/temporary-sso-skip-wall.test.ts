/**
 * A saved skipped profile returns to the sign-in wall when the temporary flag is off.
 * The hotkey gate and the render gate both use that same decision (MB-4).
 */
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readText } from './test-helpers/read-text'
import { ALLOW_TEMP_SSO_SKIP, appSignInBlocked, signInWallRequired } from './temporary-sso-skip'

describe('saved skipped profile', () => {
  it('hits the sign-in wall once the temporary flag is false', () => {
    expect(ALLOW_TEMP_SSO_SKIP).toBe(true)
    expect(
      signInWallRequired({
        allowTempSkip: false,
        microsoftAuth: 'skipped',
        configured: true,
        enforced: true,
        signedIn: false,
        orgLock: false
      })
    ).toBe(true)
    expect(
      signInWallRequired({
        allowTempSkip: false,
        microsoftAuth: 'skipped',
        configured: false,
        enforced: true,
        signedIn: false,
        orgLock: false
      })
    ).toBe(true)
    expect(
      signInWallRequired({
        allowTempSkip: true,
        microsoftAuth: 'skipped',
        configured: false,
        enforced: true,
        signedIn: false,
        orgLock: false
      })
    ).toBe(false)
    const app = readText(join(__dirname, '../renderer/src/App.tsx'), 'utf8')
    const hotkey = app.slice(app.indexOf('const onboardingGate'), app.indexOf("if (a !== 'hide'"))
    const wall = app.slice(app.indexOf('const signInRequired'), app.indexOf('const signInGate = (status'))
    expect(hotkey).toContain('appSignInBlocked')
    expect(wall).toContain('appSignInBlocked')
    const shared = readText(join(__dirname, 'temporary-sso-skip.ts'), 'utf8')
    expect(shared).toContain('return signInWallRequired(skipWallInput')
    expect(
      appSignInBlocked(false, null, 'skipped')
    ).toBe(true)
    expect(
      appSignInBlocked(false, { configured: false, signedIn: false, enforced: true, orgLock: false }, 'skipped')
    ).toBe(false)
    expect(
      appSignInBlocked(false, { configured: true, signedIn: false, enforced: true, orgLock: true }, 'skipped')
    ).toBe(true)
  })
})
