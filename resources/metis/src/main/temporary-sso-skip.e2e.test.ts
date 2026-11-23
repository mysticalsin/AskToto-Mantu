/**
 * A release build refuses the temporary SSO skip and does not admit the core workflow.
 * The sign-in wall that collects the name is covered in the renderer.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { app } from 'electron'
import { requireAuth, authStatus, getGraphTokenOutcome } from './auth'
import { getSettings } from './store'
import { applyTemporarySsoSkip } from './temporary-sso-skip'

vi.mock('electron')

function assertAdmitted(action: string): void {
  if (!requireAuth()) throw new Error(`Not signed in. (${action})`)
}

describe('temporary SSO skip is refused in a release build', () => {
  let userData: string
  const envKeys = ['AZURE_CLIENT_ID', 'AZURE_TENANT_ID', 'ASKTOTO_ALLOWED_DOMAIN', 'ASKTOTO_REQUIRE_AUTH']

  beforeEach(() => {
    userData = mkdtempSync(join(tmpdir(), 'metis-skip-e2e-'))
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) =>
      name === 'userData' ? userData : join(userData, name)
    )
    ;(app as { isPackaged?: boolean }).isPackaged = true
    for (const key of envKeys) delete process.env[key]
  })

  afterEach(() => {
    rmSync(userData, { recursive: true, force: true })
    for (const key of envKeys) delete process.env[key]
  })

  it('refuses Skip for now in a release build and leaves the seat signed out', async () => {
    const refused = { ok: false as const, error: 'Sign in with your Mantu account.' }
    expect(applyTemporarySsoSkip('')).toEqual(refused)
    expect(applyTemporarySsoSkip('Ada Example')).toEqual(refused)
    expect(getSettings().microsoftAuth).toBe('signedOut')
    expect(getSettings().profile.name).toBe('')
    expect(getSettings().profile.role).toBe('')
    expect(authStatus().signedIn).toBe(false)
    expect(requireAuth()).toBe(false)
    await expect(getGraphTokenOutcome(['User.Read'])).resolves.toEqual({ ok: false, reason: 'not_configured' })
    expect(() => assertAdmitted('listen')).toThrow(/Not signed in/)
  })
})
