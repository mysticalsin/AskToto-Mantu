import { describe, expect, it, vi } from 'vitest'
import { SettingsSchema, DEFAULT_SETTINGS } from '../shared/ipc'
import { dropRetired } from '../shared/settings-migrations'
import { RETIRED_DIRECT_CLOUDFLARE_SETTING_KEYS, retireDirectCloudflareState } from './cloudflare-legacy-migration'
import { resolveCloudSttCredentials } from './cloud-stt/credentials'

const VALID_PROXY_KEY = `mpk_${'Zx9'.repeat(13)}`

function fakeStore(initialKey: string, legacySettings: boolean) {
  const state = { key: initialKey, legacy: legacySettings }
  const logs: string[] = []
  return {
    state,
    logs,
    deps: {
      readCloudflareKey: () => state.key,
      deleteCloudflareKey: vi.fn(() => {
        state.key = ''
      }),
      scrubRetiredSettings: vi.fn(() => {
        const had = state.legacy
        state.legacy = false
        return had
      }),
      log: (line: string) => logs.push(line)
    }
  }
}

describe('retireDirectCloudflareState (N1 migration)', () => {
  it.each([
    ['account token', `cfut_${'A'.repeat(40)}`],
    ['40-char legacy token', 'a'.repeat(40)],
    ['JSON payload', '{"token":"x","baseUrl":"https://x"}'],
    ['URL', 'https://gateway.example/v1']
  ])('deletes a %s from the cloudflare slot and clears legacy ids', (_label, secret) => {
    const s = fakeStore(secret, true)
    expect(retireDirectCloudflareState(s.deps)).toEqual({ clearedKey: true, clearedSettings: true })
    expect(s.state).toEqual({ key: '', legacy: false })
    expect(s.logs.join('\n')).not.toContain(secret)
  })

  it('keeps a valid Worker proxy key', () => {
    const s = fakeStore(VALID_PROXY_KEY, false)
    expect(retireDirectCloudflareState(s.deps)).toEqual({ clearedKey: false, clearedSettings: false })
    expect(s.state.key).toBe(VALID_PROXY_KEY)
    expect(s.deps.deleteCloudflareKey).not.toHaveBeenCalled()
  })

  it('is idempotent and silent on an empty store', () => {
    const s = fakeStore(`cfat_${'B'.repeat(40)}`, true)
    retireDirectCloudflareState(s.deps)
    const logsAfterFirst = s.logs.length
    expect(retireDirectCloudflareState(s.deps)).toEqual({ clearedKey: false, clearedSettings: false })
    expect(s.logs).toHaveLength(logsAfterFirst)
  })

  it('never throws when the store faults, and never logs the secret', () => {
    const secret = `cfut_${'C'.repeat(40)}`
    const s = fakeStore(secret, true)
    s.deps.deleteCloudflareKey.mockImplementation(() => {
      throw new Error(`boom ${secret}`)
    })
    expect(() => retireDirectCloudflareState(s.deps)).not.toThrow()
    expect(s.logs.join('\n')).not.toContain(secret)
  })
})

describe('dropRetired (settings write path)', () => {
  it('removes only the retired keys, leaves the input untouched and is idempotent', () => {
    const raw = { cloudflareAccountId: 'a'.repeat(32), cfAiGatewayId: 'gw', theme: 'dark' }
    const once = dropRetired(raw)
    expect(once).toEqual({ theme: 'dark' })
    expect(raw.cloudflareAccountId).toBe('a'.repeat(32))
    expect(dropRetired(once)).toEqual({ theme: 'dark' })
  })
})

describe('N1: env, config and managed-profile import cannot revive the retired settings', () => {
  it('a profile/config carrying the retired keys parses without them', () => {
    const parsed = SettingsSchema.parse({
      ...DEFAULT_SETTINGS,
      cloudflareAccountId: 'a'.repeat(32),
      cfAiGatewayId: 'gw'
    })
    for (const key of RETIRED_DIRECT_CLOUDFLARE_SETTING_KEYS) expect(Object.keys(parsed)).not.toContain(key)
  })

  it('CF account/gateway/token env vars do not make Nova-3 resolve', () => {
    const saved = { ...process.env }
    process.env.CF_ACCOUNT_ID = 'a'.repeat(32)
    process.env.CF_AI_GATEWAY_ID = 'gw'
    process.env.METIS_CF_AI_GATEWAY_ID = 'gw'
    process.env.CLOUDFLARE_API_TOKEN = 'x'.repeat(40)
    process.env.CF_API_TOKEN = 'x'.repeat(40)
    try {
      const r = resolveCloudSttCredentials({ provider: 'cloudflare-nova3', cloudflareToken: 'x'.repeat(40) } as never)
      expect(r.ok).toBe(false)
    } finally {
      process.env = saved
    }
  })
})
