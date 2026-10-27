/**
 * SEC-212 W5: the main renderer's connect-src lists only what the renderer itself fetches. Provider traffic
 * comes from the main process, so a compromised renderer must not be able to POST data to a provider API
 * (with the attacker's own key) just because that API sits in the page CSP.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const html = readFileSync(join(__dirname, '../../index.html'), 'utf8')
const policy = html.slice(html.indexOf('content="default-src'))
const connectSrc = policy.slice(policy.indexOf('connect-src'), policy.indexOf('script-src')).trim()
const hosts = connectSrc
  .replace(/;$/, '')
  .split(/\s+/)
  .slice(1)
  .filter((t) => /^https?:/.test(t))

describe('renderer CSP connect-src', () => {
  it('names no model-provider or Dust API host', () => {
    const providerLike = hosts.filter((h) => !/huggingface\.co|hf\.co|cdn\.jsdelivr\.net/.test(h))
    expect(providerLike).toEqual([])
  })

  it('keeps the hosts the in-renderer Whisper worker downloads from, and the local origins', () => {
    expect(hosts).toEqual(
      expect.arrayContaining(['https://huggingface.co', 'https://cdn.jsdelivr.net', 'https://*.hf.co'])
    )
    expect(connectSrc).toContain("'self'")
    expect(connectSrc).toContain('asr-model:')
  })
})
