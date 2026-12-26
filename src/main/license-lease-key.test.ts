import { createPrivateKey, sign } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { app } from 'electron'
import {
  devLeasePublicKeyForTests,
  embeddedLicenseLeasePubkeyAvailable,
  getLicenseLeasePublicKeyRaw
} from './license-lease-key'
import { verifyLease } from './license'

vi.mock('electron')
vi.mock('./store', () => ({
  getSettings: () => ({}),
  setSettings: () => ({})
}))

// Test-only private half matching DEV_LEASE_PUBLIC_KEY in license-lease-key.ts.
const FIXTURE_PRIVATE_KEY_PEM = Buffer.from(
  'LS0tLS1CRUdJTiBQUklWQVRFIEtFWS0tLS0tCk1DNENBUUF3QlFZREsyVndCQ0lFSU5CMFVLNFVYU0xuNm1YSU9kaE45SWc1WW43QzFjVlpHMUpvdzJVcjYyeE0KLS0tLS1FTkQgUFJJVkFURSBLRVktLS0tLQo=',
  'base64'
).toString('utf8')

function signDevLease(): string {
  const now = Date.now()
  const payload = {
    licenseKey: 'ATK-TEST1234',
    machineId: 'machine-1',
    companyName: 'Acme Corp',
    seatCap: 5,
    issuedAt: now,
    notAfter: now + 7 * 24 * 60 * 60 * 1000
  }
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  const signature = sign(null, Buffer.from(payloadB64, 'utf8'), createPrivateKey(FIXTURE_PRIVATE_KEY_PEM))
  return `${payloadB64}.${signature.toString('base64url')}`
}

describe('license-lease-key fail-closed packaged behavior', () => {
  const originalResourcesPath = process.resourcesPath
  const mutableApp = app as unknown as { isPackaged?: boolean }
  const originalIsPackaged = mutableApp.isPackaged
  let resourcesDir: string

  beforeEach(() => {
    resourcesDir = mkdtempSync(join(tmpdir(), 'metis-lease-key-'))
    Object.defineProperty(process, 'resourcesPath', { value: resourcesDir, configurable: true })
  })

  afterEach(() => {
    mutableApp.isPackaged = originalIsPackaged
    Object.defineProperty(process, 'resourcesPath', { value: originalResourcesPath, configurable: true })
    rmSync(resourcesDir, { recursive: true, force: true })
  })

  it('falls back to the dev placeholder key only in unpackaged builds when pubkey.json is absent', () => {
    mutableApp.isPackaged = false

    expect(getLicenseLeasePublicKeyRaw()).toBe(devLeasePublicKeyForTests())
    expect(embeddedLicenseLeasePubkeyAvailable()).toBe(false)
    expect(verifyLease(signDevLease())).not.toBeNull()
  })

  it('fails closed in packaged builds when pubkey.json is absent and rejects dev-key leases', () => {
    mutableApp.isPackaged = true

    expect(getLicenseLeasePublicKeyRaw()).toBeNull()
    expect(embeddedLicenseLeasePubkeyAvailable()).toBe(false)
    expect(verifyLease(signDevLease())).toBeNull()
  })

  it('refuses a packaged pubkey.json that still carries the dev placeholder key', () => {
    mutableApp.isPackaged = true
    const dir = join(resourcesDir, 'license-lease')
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, 'pubkey.json'),
      JSON.stringify({ algorithm: 'ed25519', publicKey: devLeasePublicKeyForTests() })
    )

    expect(getLicenseLeasePublicKeyRaw()).toBeNull()
    expect(embeddedLicenseLeasePubkeyAvailable()).toBe(false)
    expect(verifyLease(signDevLease())).toBeNull()
  })

  it('uses a real provisioned pubkey.json in packaged builds', () => {
    mutableApp.isPackaged = true
    const dir = join(resourcesDir, 'license-lease')
    const provisionedKey = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'pubkey.json'), JSON.stringify({ algorithm: 'ed25519', publicKey: provisionedKey }))

    expect(getLicenseLeasePublicKeyRaw()).toBe(provisionedKey)
    expect(embeddedLicenseLeasePubkeyAvailable()).toBe(true)
  })
})
