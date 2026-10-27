import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * NEW-2: docs and scripts describe ONLY the proxy-key flow and say a direct Cloudflare token must never be embedded.
 * Fails if any of them instructs embedding an account/API token, or documents the retired direct-account inputs
 * without refusing them.
 */
const root = join(__dirname, '..')
const read = (...p: string[]): string => readFileSync(join(root, ...p), 'utf8').replace(/\r\n/g, '\n')

const DOCS = {
  'docs/CLOUDFLARE.md': read('docs', 'CLOUDFLARE.md'),
  'docs/security/EMBEDDED-KEY-ROTATION.md': read('docs', 'security', 'EMBEDDED-KEY-ROTATION.md'),
  'README.md': read('README.md'),
  'cloudflare-proxy/README.md': read('cloudflare-proxy', 'README.md')
}
const SCRIPTS = {
  'scripts/embed-cloudflare-key.mjs': read('scripts', 'embed-cloudflare-key.mjs'),
  'scripts/rotate-embedded-keys.mjs': read('scripts', 'rotate-embedded-keys.mjs'),
  'scripts/check-embedded-cloudflare-key.mjs': read('scripts', 'check-embedded-cloudflare-key.mjs'),
  'scripts/check-cloudflare-key-valid.mjs': read('scripts', 'check-cloudflare-key-valid.mjs'),
  'cloudflare-proxy/provision-embedded-key.mjs': read('cloudflare-proxy', 'provision-embedded-key.mjs')
}
const RETIRED = /METIS_CLOUDFLARE_(API_TOKEN|ACCOUNT_ID|BASE_URL)/
const REFUSAL = /refus|never|retired|no longer|must not|not accepted|unset/i

describe('docs and scripts describe only the proxy-key embed flow', () => {
  it('docs/CLOUDFLARE.md states a direct Cloudflare token must never be embedded and names the proxy-key flow', () => {
    const doc = DOCS['docs/CLOUDFLARE.md']
    expect(doc).toMatch(/never be embedded/i)
    expect(doc).toContain('METIS_PROXY_KEYS')
    expect(doc).toContain('embedded-default')
    expect(doc).toMatch(/`METIS_PROXY_KEY`/)
  })

  it('no doc or script mentions a retired direct-account input except to refuse it', () => {
    for (const [name, text] of [...Object.entries(DOCS), ...Object.entries(SCRIPTS)]) {
      for (const line of text.split('\n')) {
        if (RETIRED.test(line)) expect(line, `${name}: ${line.trim()}`).toMatch(REFUSAL)
      }
    }
  })

  it('no doc describes a "direct account" embed shape or a {token,baseUrl} payload as supported', () => {
    for (const [name, text] of Object.entries(DOCS)) {
      expect(text, name).not.toMatch(/direct (cloudflare )?account (credential|shape)/i)
      expect(text, name).not.toContain('{token,baseUrl}')
      expect(text, name).not.toMatch(/two shapes/i)
    }
  })

  it('no doc command embeds an account token: no embed/dist command line carries a METIS_CLOUDFLARE_ variable', () => {
    for (const [name, text] of Object.entries(DOCS)) {
      for (const line of text.split('\n')) {
        if (/\b(npm run|node scripts\/embed)/.test(line)) expect(line, `${name}: ${line.trim()}`).not.toMatch(RETIRED)
      }
    }
  })

  it('the embed script help says a direct Cloudflare token must NEVER be embedded', () => {
    expect(SCRIPTS['scripts/embed-cloudflare-key.mjs']).toMatch(/must NEVER be embedded/)
  })

  it('no script writes or derives a Cloudflare account URL for the embedded blob', () => {
    expect(SCRIPTS['scripts/embed-cloudflare-key.mjs']).not.toMatch(/client\/v4\/accounts/)
    expect(SCRIPTS['scripts/check-cloudflare-key-valid.mjs']).not.toMatch(/client\/v4\/accounts/)
  })
})
