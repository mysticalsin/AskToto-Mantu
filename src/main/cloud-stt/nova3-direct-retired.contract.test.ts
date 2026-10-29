/**
 * N1 (final audit): the user-pasted direct Cloudflare account-token path for Nova-3 is RETIRED.
 * The `cloudflare` secret slot holds only a Worker proxy key; nothing sends it, or any account token, to a
 * gateway/account-derived URL. Release builds use the Worker proxy only.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type WebSocket from 'ws'
import { BaseSettingsSchema, DEFAULT_SETTINGS, SetApiKeyPayloadSchema } from '../../shared/ipc'
import { applySettingsSetGuards } from '../settings/settings-set-guards'
import { resolveCloudSttCredentials } from './credentials'
import { startCloudSttLive, stopCloudSttLive } from './live-session'

const SRC = join(__dirname, '..', '..')
const RETIRED_KEYS = ['cloudflareAccountId', 'cfAiGatewayId'] as const
// Shapes the existing proxy-key check (embedded-key-shape) refuses: account/API token, JSON, URL.
const ACCOUNT_TOKEN = `cfut_${'A'.repeat(40)}`
const LEGACY_40 = 'a'.repeat(40)

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) return sourceFiles(p)
    return /\.(ts|tsx|mjs|js)$/.test(name) && !/\.test\.|\.spec\./.test(name) ? [p] : []
  })
}

describe('N1: direct Cloudflare Nova-3 path is removed', () => {
  it('no non-test source builds a gateway.ai.cloudflare.com URL', () => {
    const offenders = sourceFiles(SRC).filter((f) => /gateway\.ai\.cloudflare\.com/.test(readFileSync(f, 'utf8')))
    expect(offenders).toEqual([])
  })

  it('the retired account/gateway id settings no longer exist in the schema or defaults', () => {
    for (const key of RETIRED_KEYS) {
      expect(Object.keys(BaseSettingsSchema.shape)).not.toContain(key)
      expect(Object.keys(DEFAULT_SETTINGS)).not.toContain(key)
    }
  })

  it('the renderer never shows or patches the retired settings', () => {
    const settingsDir = join(SRC, 'renderer', 'src', 'features', 'settings')
    const rels = readdirSync(settingsDir).filter((f) => /^(AiSection|AudioTab)\.tsx$/.test(f))
    expect(rels).toHaveLength(2)
    for (const rel of rels) {
      const text = readFileSync(join(settingsDir, rel), 'utf8')
      // Booleans only: a failing assertion must not dump a whole component source into the log.
      for (const key of RETIRED_KEYS) expect(`${rel}:${key}:${text.includes(key)}`).toBe(`${rel}:${key}:false`)
      expect(/account API token|Cloudflare account ID/i.test(text)).toBe(false)
    }
  })

  it('settings:set drops the retired keys before anything is persisted', async () => {
    const p: Record<string, unknown> = {
      cloudflareAccountId: 'a'.repeat(32),
      cfAiGatewayId: 'gw',
      theme: 'dark'
    }
    await applySettingsSetGuards(p, {}, async () => undefined)
    expect(p).toEqual({ theme: 'dark' })
  })

  it('X1: the schema refuses Cloudflare account/gateway API hosts as the Worker endpoint', () => {
    const bad = [
      `https://api.cloudflare.com/client/v4/accounts/${'a'.repeat(32)}/ai/v1`,
      'https://API.Cloudflare.com/client/v4',
      'https://gateway.ai.cloudflare.com/v1/acct/gw/workers-ai',
      'https://user@gateway.ai.cloudflare.com:443/v1',
      'https://api.cloudflare.com.'
    ]
    for (const url of bad) {
      expect(BaseSettingsSchema.shape.cloudflareBaseUrl.safeParse(url).success, url.slice(0, 40)).toBe(false)
    }
    for (const ok of ['', 'https://metis-cloudflare-proxy.example.workers.dev/v1', 'https://proxy.example.com/v1']) {
      expect(BaseSettingsSchema.shape.cloudflareBaseUrl.safeParse(ok).success, ok).toBe(true)
    }
  })

  it('the setApiKey contract refuses an account-token-shaped value for the cloudflare slot', () => {
    for (const bad of [ACCOUNT_TOKEN, LEGACY_40, '{"token":"x"}', 'https://gateway.example/v1']) {
      expect(SetApiKeyPayloadSchema.safeParse({ provider: 'cloudflare', key: bad }).success).toBe(false)
    }
    const proxyKey = `mpk_${'Zx9'.repeat(13)}`
    expect(SetApiKeyPayloadSchema.safeParse({ provider: 'cloudflare', key: proxyKey }).success).toBe(true)
    // clearing (empty) and other providers are untouched
    expect(SetApiKeyPayloadSchema.safeParse({ provider: 'cloudflare', key: '' }).success).toBe(true)
    expect(SetApiKeyPayloadSchema.safeParse({ provider: 'anthropic', key: LEGACY_40 }).success).toBe(true)
  })
})

describe('N1: the cloud-STT resolver never uses the cloudflare slot as a Nova-3 account token', () => {
  it('refuses cloudflare-nova3 even when a token, account id and gateway id are supplied', () => {
    const r = resolveCloudSttCredentials({
      provider: 'cloudflare-nova3',
      cloudflareToken: ACCOUNT_TOKEN,
      cloudflareAccountId: 'a'.repeat(32),
      cloudflareBaseUrl: `https://api.cloudflare.com/client/v4/accounts/${'a'.repeat(32)}/ai/v1`,
      gatewayId: 'default'
    } as never)
    expect(r.ok).toBe(false)
    expect(JSON.stringify(r)).not.toContain(ACCOUNT_TOKEN)
  })

  it('starting Nova-3 opens no socket and says so honestly', async () => {
    const opened: string[] = []
    class SpyWs {
      constructor(url: string) {
        opened.push(url)
      }
    }
    const r = await startCloudSttLive(
      {
        provider: 'cloudflare-nova3',
        cloudflareToken: ACCOUNT_TOKEN,
        cloudflareAccountId: 'a'.repeat(32),
        gatewayId: 'default',
        WebSocketImpl: SpyWs as unknown as typeof WebSocket
      } as never,
      { onFinal: () => {} }
    )
    expect(r.ok).toBe(false)
    expect(opened).toEqual([])
    expect(JSON.stringify(r)).not.toContain(ACCOUNT_TOKEN)
    await stopCloudSttLive()
  })

  it('Soniox (its own key slot) still resolves', () => {
    expect(resolveCloudSttCredentials({ provider: 'soniox', sonioxApiKey: 'k' })).toMatchObject({
      ok: true,
      provider: 'soniox'
    })
  })
})
