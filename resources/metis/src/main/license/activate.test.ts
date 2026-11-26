import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { app } from 'electron'
import { LICENSE_ACTIVATION_OPEN } from '@shared/license-types'
import type { Settings } from '@shared/ipc'

vi.mock('electron')

let testSettings: Settings
vi.mock('../store', () => ({
  getSettings: () => testSettings,
  setSettings: (patch: Partial<Settings>) => {
    testSettings = { ...testSettings, ...patch }
    return testSettings
  }
}))

const registerInstall = vi.fn()
vi.mock('./client', async (orig) => {
  const real = await orig<typeof import('./client')>()
  return {
    ...real,
    getLicenseClient: () => ({ ...real.unavailableLicenseClient, registerInstall })
  }
})

import { activate, identitySnapshot, maybeRegisterInstall, resetRegisterAttemptForTests, status } from './activate'
import { readInstallIdentity } from './install'

describe('member-pass activate foundation', () => {
  let ud: string

  beforeEach(() => {
    ud = mkdtempSync(join(tmpdir(), 'metis-activate-'))
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((n: string) => (n === 'userData' ? ud : join(ud, n)))
    ;(app.getVersion as ReturnType<typeof vi.fn>).mockReturnValue('1.6.6-test')
    testSettings = { licenseServerUrl: '' } as Settings
    resetRegisterAttemptForTests()
    registerInstall.mockReset()
    registerInstall.mockResolvedValue({ ok: false, error: 'network' })
  })

  afterEach(() => {
    rmSync(ud, { recursive: true, force: true })
  })

  it('ships with LICENSE_ACTIVATION_OPEN=false', () => {
    expect(LICENSE_ACTIVATION_OPEN).toBe(false)
  })

  it('activate(key) runs the real client path and returns ActivationUnavailable', async () => {
    const r = await activate('ATK-7QHM2K9X3VBN8ZC1FGJ0')
    expect(r.ok).toBe(false)
    expect(r.error).toBe('activation_unavailable')
    expect(r.status.state).toBe('unlicensed')
    expect(r.status.edition).toBe('personal')
    expect(r.status.activationOpen).toBe(false)
  })

  it('never pretends success and never writes a licensed cache while closed', async () => {
    await activate('ATK-7QHM2K9X3VBN8ZC1FGJ0')
    const s = status()
    expect(s.state).toBe('unlicensed')
    expect(s.source).toBe('none')
  })

  it('identity snapshot is local, fast, and honest about a pending member number', () => {
    const snap = identitySnapshot()
    expect(snap.memberNumber).toBeNull()
    expect(snap.memberNumberLabel).toBe('pending')
    expect(snap.installedAtLabel).toMatch(/^Installed /)
    expect(snap.serialDisplay.length).toBeGreaterThan(0)
    expect(snap.license.state).toBe('unlicensed')
    const again = readInstallIdentity(ud)
    expect(again.installId).toBe(snap.installId)
    expect(again.memberNumber).toBeNull()
  })

  describe('register-install retry', () => {
    const flush = () => new Promise((r) => setTimeout(r, 0))

    it('retries after a rejected request and assigns the member number', async () => {
      registerInstall.mockRejectedValueOnce(new Error('offline'))
      maybeRegisterInstall()
      await flush()
      registerInstall.mockResolvedValueOnce({ ok: true, memberNumber: 42 })
      maybeRegisterInstall()
      await flush()
      expect(registerInstall).toHaveBeenCalledTimes(2)
      expect(readInstallIdentity(ud).memberNumber).toBe(42)
    })

    it('retries after a non-ok result', async () => {
      maybeRegisterInstall()
      await flush()
      registerInstall.mockResolvedValueOnce({ ok: true, memberNumber: 7 })
      maybeRegisterInstall()
      await flush()
      expect(registerInstall).toHaveBeenCalledTimes(2)
      expect(readInstallIdentity(ud).memberNumber).toBe(7)
    })

    it('sends one request for concurrent calls', async () => {
      maybeRegisterInstall()
      maybeRegisterInstall()
      await flush()
      expect(registerInstall).toHaveBeenCalledTimes(1)
    })

    it('stops requesting once a member number is assigned', async () => {
      registerInstall.mockResolvedValueOnce({ ok: true, memberNumber: 9 })
      maybeRegisterInstall()
      await flush()
      maybeRegisterInstall()
      await flush()
      expect(registerInstall).toHaveBeenCalledTimes(1)
    })
  })
})
