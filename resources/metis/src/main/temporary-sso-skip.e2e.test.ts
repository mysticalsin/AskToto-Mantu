/**
 * Temporary SSO skip writes a named skipped seat and then admits the core workflow.
 * The sign-in wall that collects the name is covered in the renderer.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { app } from 'electron'
import { requireAuth, authStatus, getGraphTokenOutcome } from './auth'
import { getSettings, setSettings } from './store'
import { applyTemporarySsoSkip } from './temporary-sso-skip'

vi.mock('electron')

function assertAdmitted(action: string): void {
  if (!requireAuth()) throw new Error(`Not signed in. (${action})`)
}

describe('temporary SSO skip reaches the main workflow', () => {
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

  it('keeps an empty name out, then admits a named skipped seat', async () => {
    expect(applyTemporarySsoSkip('')).toEqual({ ok: false, error: 'Name is required.' })
    expect(getSettings().profile.name).toBe('')
    expect(getSettings().profile.role).toBe('')
    expect(requireAuth()).toBe(false)

    expect(applyTemporarySsoSkip('Ada Example')).toEqual({ ok: true })
    expect(getSettings().microsoftAuth).toBe('skipped')
    expect(getSettings().onboardingDone).toBe(false)
    expect(getSettings().profile.name).toBe('Ada Example')
    expect(getSettings().profile.role).toBe('')
    expect(authStatus().signedIn).toBe(false)
    expect(requireAuth()).toBe(true)
    await expect(getGraphTokenOutcome(['User.Read'])).resolves.toEqual({ ok: false, reason: 'not_configured' })

    expect(() => assertAdmitted('listen')).not.toThrow()
    expect(() => assertAdmitted('transcript')).not.toThrow()
    expect(() => assertAdmitted('review')).not.toThrow()
    setSettings({ showLiveTranscript: true, recordingConsent: true, onboardingDone: true, onboardingDoneAt: 1 })
    expect(getSettings().showLiveTranscript).toBe(true)
    expect(getSettings().onboardingDone).toBe(true)
    expect(getSettings().microsoftAuth).toBe('skipped')
  })
})
