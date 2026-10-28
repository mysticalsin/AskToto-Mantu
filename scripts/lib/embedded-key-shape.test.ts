import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { classifyProxyKey, planEmbed } from './embedded-key-shape.mjs'

/**
 * NEW-2 (final-stack re-audit): the installer carries ONLY a scoped Worker proxy key (the value that goes into the
 * Worker's METIS_PROXY_KEYS as "embedded-default"), never a direct Cloudflare account/API token or global key.
 * Every fake credential below is assembled at runtime so no real-looking secret is committed.
 */
const rnd = (n: number, alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789'): string =>
  Array.from({ length: n }, (_, i) => alphabet[(i * 7 + 3) % alphabet.length]).join('')
const proxyKey = (): string => ['cfpk', rnd(32)].join('_')
const tokenShapes = (): Record<string, string> => ({
  userToken: 'cfut_' + rnd(40),
  accountToken: 'cfat_' + rnd(40),
  globalKeyPrefix: 'cfk_' + rnd(40),
  globalKey37Hex: rnd(37, '0123456789abcdef'),
  legacyApiToken40: rnd(40, 'ABCDEFGHIJKLMnopqrstuvwxyz0123456789_-'),
  jsonDirectShape: JSON.stringify({
    token: proxyKey(),
    baseUrl: ['https://api', 'cloudflare.com/client/v4/accounts/x/ai/v1'].join('.')
  }),
  urlShaped: 'https://' + ['api', 'cloudflare', 'com'].join('.') + '/client/v4/accounts/' + rnd(32, '0123456789abcdef')
})

describe('classifyProxyKey', () => {
  it('accepts a proxy-key shaped value (openssl rand -base64 32 is 44 chars)', () => {
    expect(classifyProxyKey(proxyKey()).ok).toBe(true)
    expect(classifyProxyKey('A'.repeat(43) + '=').ok).toBe(true)
  })

  it('refuses every Cloudflare token / global-key / JSON / URL shape without echoing it', () => {
    for (const [name, value] of Object.entries(tokenShapes())) {
      const r = classifyProxyKey(value)
      expect(r.ok, name).toBe(false)
      expect(JSON.stringify(r), name).not.toContain(value)
    }
  })

  it('refuses empty and too-short values', () => {
    expect(classifyProxyKey('').ok).toBe(false)
    expect(classifyProxyKey('short').ok).toBe(false)
  })
})

describe('planEmbed', () => {
  it('skips (keyless build) when no key is supplied', () => {
    expect(planEmbed({})).toEqual({ action: 'skip' })
  })

  it('embeds a proxy key as the BARE key — never JSON, never a Cloudflare URL', () => {
    const key = proxyKey()
    const plan = planEmbed({ METIS_PROXY_KEY: key })
    expect(plan).toEqual({ action: 'embed', key })
  })

  it('refuses a token-shaped METIS_PROXY_KEY', () => {
    for (const value of Object.values(tokenShapes())) {
      expect(planEmbed({ METIS_PROXY_KEY: value }).action).toBe('refuse')
    }
  })

  it('refuses the retired direct-account inputs even beside a valid proxy key', () => {
    const key = proxyKey()
    for (const name of ['METIS_CLOUDFLARE_API_TOKEN', 'METIS_CLOUDFLARE_ACCOUNT_ID', 'METIS_CLOUDFLARE_BASE_URL']) {
      expect(planEmbed({ METIS_PROXY_KEY: key, [name]: rnd(40) }).action, name).toBe('refuse')
      expect(planEmbed({ [name]: rnd(40) }).action, name).toBe('refuse')
    }
  })

  it('treats blank retired variables as unset', () => {
    expect(planEmbed({ METIS_CLOUDFLARE_API_TOKEN: '  ' })).toEqual({ action: 'skip' })
  })
})

describe('scripts/embed-cloudflare-key.mjs (spawned with fake inputs; only refusal/skip paths, nothing is written)', () => {
  const script = join(__dirname, '..', 'embed-cloudflare-key.mjs')
  const run = (env: Record<string, string>) =>
    spawnSync(process.execPath, [script], { env: { PATH: process.env.PATH ?? '', ...env }, encoding: 'utf8' })

  it('exits non-zero with a content-free message for a token-shaped key', () => {
    for (const value of Object.values(tokenShapes())) {
      const r = run({ METIS_PROXY_KEY: value })
      expect(r.status, value.slice(0, 4)).not.toBe(0)
      expect(r.stdout + r.stderr).not.toContain(value)
    }
  })

  it('exits non-zero for the legacy token env var and never echoes it', () => {
    const value = rnd(40)
    const r = run({ METIS_CLOUDFLARE_API_TOKEN: value })
    expect(r.status).not.toBe(0)
    expect(r.stdout + r.stderr).not.toContain(value)
  })

  it('is still a clean no-op with no key', () => {
    const r = run({})
    expect(r.status).toBe(0)
    expect(r.stdout).toMatch(/skipping/i)
  })
})
