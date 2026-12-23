import { describe, expect, it } from 'vitest'
import {
  CLOUD_STT_CREDENTIALS_MISSING,
  CLOUD_STT_MANAGED_DIRECT_TOKEN_BLOCKED,
  DEFAULT_CLOUD_STT_GATEWAY_ID,
  legacyDirectSttIdentity,
  readLegacyCloudflareToken,
  parseCloudflareAccountId,
  resolveCloudflareAccountId,
  resolveCloudSttCredentials,
  resolveCloudSttGatewayId
} from './credentials'
import type { CloudSttProviderId } from '../../shared/cloud-stt-provider'
import { CLOUD_STT_UNCONFIGURED } from './adapter'
import { legacyDirectTokenGated } from '../../shared/cloud-stt-provider'

describe('parseCloudflareAccountId', () => {
  it('extracts 32-hex account id from Workers AI base URL', () => {
    expect(
      parseCloudflareAccountId('https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/ai/v1')
    ).toBe('0123456789abcdef0123456789abcdef')
  })
  it('returns null for Worker proxy URLs (no account path)', () => {
    expect(parseCloudflareAccountId('https://metis-ai.example.workers.dev/v1')).toBeNull()
  })
})

describe('resolveCloudflareAccountId', () => {
  it('prefers account id from account-scoped base URL', () => {
    expect(
      resolveCloudflareAccountId({
        cloudflareBaseUrl: 'https://api.cloudflare.com/client/v4/accounts/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/ai/v1',
        cloudflareAccountId: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
      })
    ).toBe('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
  })
  it('uses seated accountId when base URL is Worker proxy (no /accounts/ path)', () => {
    expect(
      resolveCloudflareAccountId({
        cloudflareBaseUrl: 'https://metis-ai.example.workers.dev/v1',
        cloudflareAccountId: 'CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC'
      })
    ).toBe('cccccccccccccccccccccccccccccccc')
  })
  it('rejects non-32-hex account ids', () => {
    expect(
      resolveCloudflareAccountId({
        cloudflareBaseUrl: 'https://metis-ai.example.workers.dev/v1',
        cloudflareAccountId: 'not-an-account'
      })
    ).toBeNull()
  })
})

describe('resolveCloudSttCredentials', () => {
  it('honest UNCONFIGURED when provider unset', () => {
    const r = resolveCloudSttCredentials({ provider: 'unconfigured' })
    expect(r).toEqual({ ok: false, error: CLOUD_STT_UNCONFIGURED, code: 'UNCONFIGURED' })
  })

  it('honest CREDENTIALS when Nova pieces missing', () => {
    const r = resolveCloudSttCredentials({
      provider: 'cloudflare-nova3',
      cloudflareToken: 'tok',
      cloudflareBaseUrl: 'https://metis-ai.example.workers.dev/v1',
      gatewayId: 'gw'
    })
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.code).toBe('CREDENTIALS')
      expect(r.error).toBe(CLOUD_STT_CREDENTIALS_MISSING)
    }
  })

  it('resolves Nova when token + account URL + gateway present', () => {
    const r = resolveCloudSttCredentials({
      provider: 'cloudflare-nova3',
      cloudflareToken: 'cf-token',
      cloudflareBaseUrl: 'https://api.cloudflare.com/client/v4/accounts/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/ai/v1',
      gatewayId: 'metis-gw'
    })
    expect(r).toEqual({
      ok: true,
      provider: 'cloudflare-nova3',
      token: 'cf-token',
      accountId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      gatewayId: 'metis-gw'
    })
  })

  it("defaults gateway to 'default' when token+account present and gateway blank", () => {
    const r = resolveCloudSttCredentials({
      provider: 'cloudflare-nova3',
      cloudflareToken: 'cf-token',
      cloudflareBaseUrl: 'https://api.cloudflare.com/client/v4/accounts/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/ai/v1',
      gatewayId: null
    })
    expect(r).toEqual({
      ok: true,
      provider: 'cloudflare-nova3',
      token: 'cf-token',
      accountId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      gatewayId: DEFAULT_CLOUD_STT_GATEWAY_ID
    })
  })

  it('resolves Nova with seated accountId when base URL is not account-scoped', () => {
    const r = resolveCloudSttCredentials({
      provider: 'cloudflare-nova3',
      cloudflareToken: 'cf-token',
      cloudflareBaseUrl: 'https://metis-cloudflare-proxy.example.workers.dev/v1',
      cloudflareAccountId: 'dddddddddddddddddddddddddddddddd',
      gatewayId: ''
    })
    expect(r).toEqual({
      ok: true,
      provider: 'cloudflare-nova3',
      token: 'cf-token',
      accountId: 'dddddddddddddddddddddddddddddddd',
      gatewayId: DEFAULT_CLOUD_STT_GATEWAY_ID
    })
  })

  it('refuses a retired provider and does not name a socket host', () => {
    const r = resolveCloudSttCredentials({ provider: 'soniox' as CloudSttProviderId })
    expect(r).toEqual({ ok: false, error: CLOUD_STT_UNCONFIGURED, code: 'UNCONFIGURED' })
    expect(JSON.stringify(r)).not.toContain('stt-rt.soniox.com')
  })

  it('reads gateway id: settings, then env, then default', () => {
    expect(resolveCloudSttGatewayId(' from-settings ')).toBe('from-settings')
    expect(resolveCloudSttGatewayId('', { CF_AI_GATEWAY_ID: ' from-cf ' } as NodeJS.ProcessEnv)).toBe('from-cf')
    expect(resolveCloudSttGatewayId(null, { METIS_CF_AI_GATEWAY_ID: 'from-metis' } as NodeJS.ProcessEnv)).toBe(
      'from-metis'
    )
    expect(resolveCloudSttGatewayId('', {} as NodeJS.ProcessEnv)).toBe(DEFAULT_CLOUD_STT_GATEWAY_ID)
    expect(resolveCloudSttGatewayId()).toBe(DEFAULT_CLOUD_STT_GATEWAY_ID)
  })

  it('CREDENTIALS copy points to in-app Keys and names the gateway as optional', () => {
    expect(CLOUD_STT_CREDENTIALS_MISSING).toMatch(/Settings/)
    expect(CLOUD_STT_CREDENTIALS_MISSING).toMatch(/optional/i)
    // The token field is in the Audio tab, and there is no base URL field any more.
    expect(CLOUD_STT_CREDENTIALS_MISSING).toContain('Settings → Speech & dictation')
    expect(CLOUD_STT_CREDENTIALS_MISSING).not.toMatch(/base URL/i)
    expect(CLOUD_STT_CREDENTIALS_MISSING).not.toMatch(/—/)
  })

  it('CREDENTIALS copy names no environment variable, mode flag or URL template (P4)', () => {
    expect(CLOUD_STT_CREDENTIALS_MISSING).not.toMatch(/[A-Z][A-Z0-9]+_[A-Z0-9_]+|\.\.\.\/accounts|<id>/)
  })
})

describe('legacy direct-token gate on managed profiles', () => {
  const nova = {
    provider: 'cloudflare-nova3' as const,
    cloudflareToken: 'synthetic-cf-token',
    cloudflareBaseUrl: 'https://api.cloudflare.com/client/v4/accounts/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/ai/v1',
    gatewayId: 'metis-gw'
  }

  it('refuses the direct Cloudflare token for a managed profile even when a token is seated', () => {
    const r = resolveCloudSttCredentials({ ...nova, managedProfile: true })
    expect(r).toEqual({ ok: false, error: CLOUD_STT_MANAGED_DIRECT_TOKEN_BLOCKED, code: 'MANAGED_DIRECT_TOKEN' })
  })

  it('keeps the refusal distinct from a missing credential and free of secrets', () => {
    expect(CLOUD_STT_MANAGED_DIRECT_TOKEN_BLOCKED).not.toBe(CLOUD_STT_CREDENTIALS_MISSING)
    expect(CLOUD_STT_MANAGED_DIRECT_TOKEN_BLOCKED).not.toMatch(/—/)
    expect(CLOUD_STT_MANAGED_DIRECT_TOKEN_BLOCKED).not.toContain('synthetic-cf-token')
  })

  it('refuses before checking whether the token is present', () => {
    const r = resolveCloudSttCredentials({ provider: 'cloudflare-nova3', managedProfile: true })
    expect(r).toMatchObject({ ok: false, code: 'MANAGED_DIRECT_TOKEN' })
  })

  it('resolves exactly as before for an unmanaged profile', () => {
    expect(resolveCloudSttCredentials({ ...nova, managedProfile: false })).toEqual(resolveCloudSttCredentials(nova))
    expect(resolveCloudSttCredentials(nova)).toMatchObject({ ok: true, provider: 'cloudflare-nova3' })
  })

  it('keeps a retired provider unconfigured on a managed profile', () => {
    expect(
      resolveCloudSttCredentials({ provider: 'soniox' as CloudSttProviderId, managedProfile: true })
    ).toMatchObject({
      ok: false,
      code: 'UNCONFIGURED'
    })
    expect(resolveCloudSttCredentials({ provider: 'unconfigured', managedProfile: true })).toMatchObject({
      ok: false,
      code: 'UNCONFIGURED'
    })
  })

  it('never reads the stored Cloudflare token for a managed profile', () => {
    let reads = 0
    const read = () => {
      reads += 1
      return 'synthetic-cf-token'
    }
    expect(readLegacyCloudflareToken(true, read)).toBeNull()
    expect(reads).toBe(0)
    expect(readLegacyCloudflareToken(false, read)).toBe('synthetic-cf-token')
    expect(reads).toBe(1)
  })

  it('names the resolved identity of a direct-token request without exposing the secret', () => {
    const resolved = resolveCloudSttCredentials(nova)
    if (!resolved.ok) throw new Error('expected resolved credentials')
    const identity = legacyDirectSttIdentity(resolved)
    expect(identity).toEqual({
      provider: 'cloudflare-nova3',
      transport: 'direct-token',
      account: 'cloudflare:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      model: '@cf/deepgram/nova-3'
    })
    expect(JSON.stringify(identity)).not.toContain('synthetic-cf-token')
  })

  it('keeps a managed CLOUD_ONLY profile on the legacy transport starting with its saved token (no dead Listen)', () => {
    const settings = {
      enterpriseLive: { managed: true, inferenceMode: 'cloud-only' as const },
      brokerSpeech: { transport: 'legacy' as const }
    }
    const gated = legacyDirectTokenGated(settings)
    let reads = 0
    const token = readLegacyCloudflareToken(gated, () => {
      reads += 1
      return 'synthetic-cf-token'
    })
    expect(reads).toBe(1)
    expect(resolveCloudSttCredentials({ ...nova, cloudflareToken: token, managedProfile: gated })).toMatchObject({
      ok: true,
      provider: 'cloudflare-nova3'
    })
  })

  it('refuses the saved token and never reads it once the licensed transport is selected', () => {
    const gated = legacyDirectTokenGated({
      enterpriseLive: { managed: true, inferenceMode: 'cloud-only' as const },
      brokerSpeech: { transport: 'broker-v1' as const }
    })
    let reads = 0
    const token = readLegacyCloudflareToken(gated, () => {
      reads += 1
      return 'synthetic-cf-token'
    })
    expect(reads).toBe(0)
    expect(resolveCloudSttCredentials({ ...nova, cloudflareToken: token, managedProfile: gated })).toMatchObject({
      ok: false,
      code: 'MANAGED_DIRECT_TOKEN'
    })
  })
})
