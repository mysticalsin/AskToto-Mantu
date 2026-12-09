import { describe, expect, it, vi } from 'vitest'

vi.mock('./auth-keychain', () => ({ readKeychainAzure: () => ({}) }))
vi.mock('./logger', () => ({ mainLog: { warn: vi.fn() } }))
vi.mock('./store', () => ({ getSettings: () => ({}) }))

import {
  embeddedAzure,
  harnessIgnoresEmbeddedSso,
  lkgWriteAllowed,
  rankAzureConfig,
  type AzureRankInput
} from './auth-config'

const TENANT_A = '00000000-0000-4000-8000-00000000000a'
const TENANT_B = '00000000-0000-4000-8000-00000000000b'
const embedded = { clientId: 'embedded-client', tenantId: TENANT_A, allowedDomain: 'example.com' }
const other = { clientId: 'other-client', tenantId: TENANT_B, allowedDomain: 'example.org' }

function input(over: Partial<AzureRankInput>): AzureRankInput {
  return { env: {}, managed: {}, keychain: () => ({}), settings: {}, sticky: false, lkg: {}, embedded, ...over }
}

// PLATFORM-AC-21: a build-time Entra triple configures SSO in a packaged build; admin policy still wins.
describe('build-time embedded Entra config (PLATFORM-AC-21)', () => {
  it('is empty outside a build that defines it', () => {
    expect(embeddedAzure()).toEqual({})
  })

  it('configures SSO when no runtime source exists', () => {
    expect(rankAzureConfig(input({}))).toEqual({ config: embedded, source: 'embedded' })
  })

  it('ranks after env and the admin document, before Keychain and Settings', () => {
    expect(rankAzureConfig(input({ env: other }))?.source).toBe('env')
    expect(rankAzureConfig(input({ managed: other }))?.source).toBe('managed')
    expect(rankAzureConfig(input({ keychain: () => other }))?.source).toBe('embedded')
    expect(rankAzureConfig(input({ settings: other }))?.source).toBe('embedded')
  })

  it('ignores an implausible triple', () => {
    expect(rankAzureConfig(input({ embedded: { ...embedded, tenantId: 'not-a-guid' } }))).toBeNull()
  })

  it('does not write the LKG file', () => {
    expect(lkgWriteAllowed('embedded')).toBe(false)
  })
})

// PLATFORM-AC-22: the release harness's no-SSO opt-out drops the build-time triple only with a live inspector.
describe('release-harness opt-out over the embedded triple (PLATFORM-AC-22)', () => {
  const ws = 'ws://127.0.0.1:9229/00000000-0000-4000-8000-000000000000'

  it('needs both ASKTOTO_ALLOW_NO_SSO and a live inspector', () => {
    expect(harnessIgnoresEmbeddedSso({ ASKTOTO_ALLOW_NO_SSO: '1' }, ws)).toBe(true)
    expect(harnessIgnoresEmbeddedSso({ ASKTOTO_ALLOW_NO_SSO: 'true' }, ws)).toBe(true)
  })

  it('keeps the triple on a shipped seat, where the fuse keeps the inspector off', () => {
    expect(harnessIgnoresEmbeddedSso({ ASKTOTO_ALLOW_NO_SSO: '1' }, undefined)).toBe(false)
  })

  it('keeps the triple when the opt-out is absent, even with an inspector', () => {
    expect(harnessIgnoresEmbeddedSso({}, ws)).toBe(false)
    expect(harnessIgnoresEmbeddedSso({ ASKTOTO_ALLOW_NO_SSO: '0' }, ws)).toBe(false)
  })

  it('leaves SSO unconfigured when the harness opts out and nothing else supplies a triple', () => {
    expect(embeddedAzure(true)).toEqual({})
    expect(rankAzureConfig(input({ embedded: embeddedAzure(true) }))).toBeNull()
  })
})
