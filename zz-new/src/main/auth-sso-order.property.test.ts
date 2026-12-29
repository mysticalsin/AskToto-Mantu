import { afterEach, describe, expect, it, vi } from 'vitest'
import fc from 'fast-check'
import { app } from 'electron'
import {
  managedDocumentClaimsAzure,
  resolveLeaseConfig,
  resolveSsoConfig,
  usableAzureConfig,
  type AzureConfig,
  type SsoResolutionInput
} from './auth-config'
import { tenantMatches } from './auth-session-policy'

vi.mock('electron')

// Synthetic ids only. The shape is a GUID; none of these values is an Entra tenant.
const GUID = {
  env: '00000000-0000-4000-8000-0000000000e1',
  admin: '00000000-0000-4000-8000-0000000000a1',
  user: '00000000-0000-4000-8000-0000000000b1',
  settings: '00000000-0000-4000-8000-00000000c0de',
  lkg: '00000000-0000-4000-8000-0000000000c1'
} as const

const CLIENT = {
  env: 'env-client',
  admin: 'admin-client',
  user: 'user-client',
  settings: 'settings-client',
  lkg: 'lkg-client'
} as const

const DOMAIN = {
  env: 'env.example',
  admin: 'admin.example',
  user: 'user.example',
  settings: 'settings.example',
  lkg: 'lkg.example'
} as const

type Role = keyof typeof GUID
type Kind = 'missing' | 'invalid' | 'valid'
const KINDS: Kind[] = ['missing', 'invalid', 'valid']
const AZURE_ENV = ['AZURE_CLIENT_ID', 'AZURE_TENANT_ID', 'ASKTOTO_ALLOWED_DOMAIN'] as const

const RUNS = { seed: 34, numRuns: 200 } as const

function validTriple(role: Role): AzureConfig {
  return { clientId: CLIENT[role], tenantId: GUID[role], allowedDomain: DOMAIN[role] }
}

function layer(role: Role, kind: Kind): Partial<AzureConfig> {
  if (kind === 'missing') return {}
  if (kind === 'valid') return validTriple(role)
  return { clientId: CLIENT[role], tenantId: 'not-a-guid', allowedDomain: DOMAIN[role] }
}

function managedRaw(role: 'admin' | 'user', kind: Kind): string | null {
  if (kind === 'missing') return null
  return JSON.stringify({ azure: layer(role, kind) })
}

/** Env, then a usable admin triple, then Settings, then sticky LKG. Per-user azure is never a source. */
function expectedWinner(kinds: Record<Role, Kind>, sticky: boolean): AzureConfig | null {
  if (kinds.env === 'valid') return validTriple('env')
  if (kinds.admin === 'valid') return validTriple('admin')
  if (kinds.settings === 'valid') return validTriple('settings')
  return sticky && kinds.lkg === 'valid' ? validTriple('lkg') : null
}

function inputFor(kinds: Record<Role, Kind>, sticky: boolean): SsoResolutionInput {
  return {
    env: layer('env', kinds.env),
    adminRaw: managedRaw('admin', kinds.admin),
    userRaw: managedRaw('user', kinds.user),
    settings: layer('settings', kinds.settings),
    sticky,
    lkg: layer('lkg', kinds.lkg)
  }
}

function settingsBag(fields: Partial<AzureConfig>): Parameters<typeof resolveLeaseConfig>[0] {
  return {
    azureClientId: fields.clientId ?? '',
    azureTenantId: fields.tenantId ?? '',
    azureAllowedDomain: fields.allowedDomain ?? ''
  } as unknown as Parameters<typeof resolveLeaseConfig>[0]
}

describe('INV-34 SSO layer order', () => {
  afterEach(() => {
    for (const key of AZURE_ENV) delete process.env[key]
    delete (app as { isPackaged?: boolean }).isPackaged
  })

  it('INV-34 Keychain ranks after a free slot, and an unusable admin block does not skip it', () => {
    const keychainTriple: AzureConfig = {
      clientId: 'keychain-client',
      tenantId: '00000000-0000-4000-8000-0000000000d1',
      allowedDomain: 'keychain.example'
    }
    const keychain = (): Partial<AzureConfig> => keychainTriple
    expect(
      resolveSsoConfig({
        env: {},
        adminRaw: null,
        userRaw: null,
        settings: validTriple('settings'),
        sticky: false,
        lkg: {},
        keychain
      })
    ).toEqual(keychainTriple)
    const occupied = JSON.stringify({ azure: layer('admin', 'invalid') })
    expect(
      resolveSsoConfig({
        env: {},
        adminRaw: occupied,
        userRaw: managedRaw('user', 'valid'),
        settings: validTriple('settings'),
        sticky: false,
        lkg: {},
        keychain
      })
    ).toEqual(keychainTriple)
    const partial = JSON.stringify({ azure: { clientId: 'only-client' } })
    expect(
      resolveSsoConfig({
        env: {},
        adminRaw: partial,
        userRaw: null,
        settings: validTriple('settings'),
        sticky: true,
        lkg: validTriple('lkg'),
        keychain
      })
    ).toEqual(keychainTriple)
  })

  it('INV-34 an unusable admin azure block is absent, so Settings still apply', () => {
    const resolved = resolveLeaseConfig(
      settingsBag(validTriple('settings')),
      { azure: { clientId: 'abc', tenantId: 'not-a-guid', allowedDomain: 'example.com' } },
      { azure: validTriple('user') },
      false,
      {}
    )
    expect(resolved).toEqual(validTriple('settings'))
  })

  it('INV-34 five-layer order checked to bound 3', () => {
    for (const env of KINDS) {
      for (const admin of KINDS) {
        for (const user of KINDS) {
          for (const settings of KINDS) {
            for (const lkg of KINDS) {
              for (const sticky of [false, true]) {
                const kinds = { env, admin, user, settings, lkg }
                expect(resolveSsoConfig(inputFor(kinds, sticky))).toEqual(expectedWinner(kinds, sticky))
              }
            }
          }
        }
      }
    }
  })

  it('INV-34 fast-check samples the same five-layer order', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...KINDS),
        fc.constantFrom(...KINDS),
        fc.constantFrom(...KINDS),
        fc.constantFrom(...KINDS),
        fc.constantFrom(...KINDS),
        fc.boolean(),
        (env, admin, user, settings, lkg, sticky) => {
          const kinds = { env, admin, user, settings, lkg }
          expect(resolveSsoConfig(inputFor(kinds, sticky))).toEqual(expectedWinner(kinds, sticky))
        }
      ),
      RUNS
    )
  })

  it('INV-34 a partial admin azure key does not hide Settings or accept a per-user block', () => {
    const settings = validTriple('settings')
    const partial = JSON.stringify({ azure: { clientId: 'only-client' } })
    expect(managedDocumentClaimsAzure(partial)).toBe(true)
    expect(
      resolveSsoConfig({
        env: {},
        adminRaw: partial,
        userRaw: null,
        settings,
        sticky: false,
        lkg: {}
      })
    ).toEqual(settings)
    expect(
      resolveSsoConfig({
        env: {},
        adminRaw: partial,
        userRaw: managedRaw('user', 'valid'),
        settings,
        sticky: false,
        lkg: {}
      })
    ).toEqual(settings)
    expect(
      resolveSsoConfig({
        env: {},
        adminRaw: partial,
        userRaw: null,
        settings,
        sticky: true,
        lkg: validTriple('lkg')
      })
    ).toEqual(settings)
  })

  it('INV-34 malformed or empty admin documents do not throw and do not block Settings', () => {
    const settings = validTriple('settings')
    for (const adminRaw of ['', '{', 'null', '[]', '{"azure":null}', '{"azure":[]}', '{"azure":"x"}', '{"azure":{}}']) {
      expect(managedDocumentClaimsAzure(adminRaw)).toBe(false)
      expect(
        resolveSsoConfig({ env: {}, adminRaw, userRaw: '{', settings, sticky: false, lkg: {} })
      ).toEqual(settings)
    }
  })

  it('INV-34 non-string azure fields do not throw and are not usable', () => {
    fc.assert(
      fc.property(fc.anything(), fc.anything(), fc.anything(), (clientId, tenantId, allowedDomain) => {
        expect(() =>
          usableAzureConfig({
            clientId: clientId as string,
            tenantId: tenantId as string,
            allowedDomain: allowedDomain as string
          })
        ).not.toThrow()
      }),
      { seed: 34, numRuns: 100 }
    )
    const weird = JSON.stringify({ azure: { clientId: 1, tenantId: true, allowedDomain: { a: 1 } } })
    expect(
      resolveSsoConfig({
        env: {},
        adminRaw: weird,
        userRaw: null,
        settings: validTriple('settings'),
        sticky: false,
        lkg: {}
      })
    ).toEqual(validTriple('settings'))
  })

  it('INV-34 Settings drop a leading @ and env still outranks a broken admin block', () => {
    const resolved = resolveLeaseConfig(
      settingsBag({ ...validTriple('settings'), allowedDomain: '@settings.example' }),
      {},
      {},
      false,
      {}
    )
    expect(resolved).toEqual(validTriple('settings'))
    process.env.AZURE_CLIENT_ID = CLIENT.env
    process.env.AZURE_TENANT_ID = GUID.env
    process.env.ASKTOTO_ALLOWED_DOMAIN = DOMAIN.env
    const resolve = (): AzureConfig | null =>
      resolveLeaseConfig(
        settingsBag(validTriple('settings')),
        { azure: { clientId: 'abc', tenantId: 'not-a-guid', allowedDomain: 'example.com' } },
        {},
        true,
        { ...validTriple('lkg') } as Record<string, unknown>
      )
    expect(resolve()).toEqual(validTriple('env'))
    // Variables count in a development run only: a person can set them.
    ;(app as { isPackaged?: boolean }).isPackaged = true
    expect(resolve()).toEqual(validTriple('settings'))
  })

  it('bug class MQA-027 a domain-form tenant is not a usable config and an uppercase GUID is', () => {
    const clientId = 'client-id'
    const allowedDomain = 'example.com'
    for (const tenantId of [
      'example.onmicrosoft.com',
      'common',
      'organizations',
      'consumers',
      'REPLACE-WITH-AZURE-TENANT-ID',
      'not-a-guid',
      ''
    ]) {
      expect(usableAzureConfig({ clientId, tenantId, allowedDomain })).toBeNull()
    }
    const guid = GUID.settings
    expect(usableAzureConfig({ clientId, tenantId: guid.toUpperCase(), allowedDomain })).toEqual({
      clientId,
      tenantId: guid.toUpperCase(),
      allowedDomain
    })
    expect(tenantMatches(guid, guid.toUpperCase())).toBe(true)
    expect(tenantMatches(` ${guid} `, guid)).toBe(true)
    expect(tenantMatches('00000000-0000-4000-8000-0000000000ff', guid)).toBe(false)
  })
})
