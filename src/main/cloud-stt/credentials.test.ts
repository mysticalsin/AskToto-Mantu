import { describe, expect, it } from 'vitest'
import {
  CLOUD_STT_CREDENTIALS_MISSING,
  CLOUD_STT_NOVA3_DIRECT_RETIRED,
  legacyDirectSttIdentity,
  resolveCloudSttCredentials,
  resolveSonioxApiKey,
  SONIOX_DEFAULT_WS_URL
} from './credentials'
import * as credentials from './credentials'
import { CLOUD_STT_UNCONFIGURED } from './adapter'

describe('direct Cloudflare helpers are gone (N1)', () => {
  it.each([
    'parseCloudflareAccountId',
    'resolveCloudflareAccountId',
    'resolveCloudSttGatewayId',
    'readLegacyCloudflareToken',
    'legacyDirectTokenGated',
    'DEFAULT_CLOUD_STT_GATEWAY_ID'
  ])('%s is not exported', (name) => {
    expect(name in credentials).toBe(false)
  })
})

describe('resolveCloudSttCredentials', () => {
  it('honest UNCONFIGURED when provider unset', () => {
    const r = resolveCloudSttCredentials({ provider: 'unconfigured' })
    expect(r).toEqual({ ok: false, error: CLOUD_STT_UNCONFIGURED, code: 'UNCONFIGURED' })
  })

  it('refuses Nova-3 with the honest retirement message, whatever else is supplied', () => {
    const supplied = {
      provider: 'cloudflare-nova3',
      cloudflareToken: 'cf-token',
      cloudflareBaseUrl: 'https://api.cloudflare.com/client/v4/accounts/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/ai/v1',
      cloudflareAccountId: 'dddddddddddddddddddddddddddddddd',
      gatewayId: 'metis-gw'
    }
    const r = resolveCloudSttCredentials(supplied as never)
    expect(r).toEqual({ ok: false, error: CLOUD_STT_NOVA3_DIRECT_RETIRED, code: 'DIRECT_RETIRED' })
    expect(JSON.stringify(r)).not.toContain('cf-token')
    expect(CLOUD_STT_NOVA3_DIRECT_RETIRED).not.toMatch(/—/)
    expect(CLOUD_STT_NOVA3_DIRECT_RETIRED).not.toBe(CLOUD_STT_CREDENTIALS_MISSING)
  })

  it('refuses Soniox without a key', () => {
    expect(resolveCloudSttCredentials({ provider: 'soniox', sonioxApiKey: ' ' })).toEqual({
      ok: false,
      error: CLOUD_STT_CREDENTIALS_MISSING,
      code: 'CREDENTIALS'
    })
  })

  it('resolves Soniox when API key present', () => {
    const r = resolveCloudSttCredentials({ provider: 'soniox', sonioxApiKey: 'sx-key' })
    expect(r).toEqual({
      ok: true,
      provider: 'soniox',
      apiKey: 'sx-key',
      wsUrl: SONIOX_DEFAULT_WS_URL
    })
  })

  it('prefers seated Soniox key over env', () => {
    expect(resolveSonioxApiKey(' seated ', { SONIOX_API_KEY: 'env-key' } as NodeJS.ProcessEnv)).toBe('seated')
    expect(resolveSonioxApiKey('', { SONIOX_API_KEY: 'env-key' } as NodeJS.ProcessEnv)).toBe('env-key')
    expect(resolveSonioxApiKey(null, {} as NodeJS.ProcessEnv)).toBeNull()
  })

  it('CREDENTIALS copy points to in-app Keys and treats Soniox as optional', () => {
    expect(CLOUD_STT_CREDENTIALS_MISSING).toMatch(/Settings/)
    expect(CLOUD_STT_CREDENTIALS_MISSING).toMatch(/optional/i)
    expect(CLOUD_STT_CREDENTIALS_MISSING).not.toMatch(/—/)
  })
})

describe('legacy direct path after N1', () => {
  it('Nova-3 is refused for managed and unmanaged profiles alike (no saved token is ever consulted)', () => {
    for (const managedProfile of [true, false]) {
      expect(resolveCloudSttCredentials({ provider: 'cloudflare-nova3', managedProfile } as never)).toMatchObject({
        ok: false,
        code: 'DIRECT_RETIRED'
      })
    }
  })

  it('does not gate the Soniox key seat or change the unconfigured refusal', () => {
    expect(resolveCloudSttCredentials({ provider: 'soniox', sonioxApiKey: 'synthetic-sx' })).toMatchObject({
      ok: true,
      provider: 'soniox'
    })
    expect(resolveCloudSttCredentials({ provider: 'unconfigured' })).toMatchObject({
      ok: false,
      code: 'UNCONFIGURED'
    })
  })

  it('names the resolved identity of a Soniox request without exposing the secret', () => {
    const soniox = resolveCloudSttCredentials({ provider: 'soniox', sonioxApiKey: 'synthetic-sx' })
    if (!soniox.ok) throw new Error('expected resolved credentials')
    expect(legacyDirectSttIdentity(soniox)).toEqual({
      provider: 'soniox',
      transport: 'direct-token',
      account: 'soniox-key',
      model: null
    })
  })

})
