/**
 * A saved skipped profile returns to the sign-in wall when the temporary flag is off.
 * The hotkey gate and the render gate both use that same decision (MB-4).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ALLOW_TEMP_SSO_SKIP, signInWallRequired } from './temporary-sso-skip'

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
    const app = readFileSync(join(__dirname, '../renderer/src/App.tsx'), 'utf8')
    const hotkey = app.slice(app.indexOf('const onboardingGate'), app.indexOf("if (a !== 'hide'"))
    const wall = app.slice(app.indexOf('const signInRequired'), app.indexOf('const signInGate = (status'))
    expect(hotkey).toContain('signInWallRequired')
    expect(wall).toContain('signInWallRequired')
    expect(hotkey).toContain('ALLOW_TEMP_SSO_SKIP')
    expect(wall).toContain('ALLOW_TEMP_SSO_SKIP')
  })
})
