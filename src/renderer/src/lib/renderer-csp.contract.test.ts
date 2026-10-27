/**
 * SEC-212 W5: the main renderer's connect-src lists only what the renderer itself fetches. Provider traffic
 * comes from the main process, so a compromised renderer must not be able to POST data to a provider API
 * (with the attacker's own key) just because that API sits in the page CSP.
 *
 * Packaged Whisper reads weights and ORT WASM through asr-model:// only (whisper.worker.ts), so the packaged
 * policy names no remote host at all. The Hugging Face / jsDelivr hosts the dev-only remote fallback needs are
 * added by the dev server alone (scripts/renderer-csp-dev.ts). blob: stays in script/connect/worker-src: ORT
 * imports its cross-origin (asr-model://) loader through a blob URL.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEV_REMOTE_MODEL_HOSTS, withDevRemoteModelHosts } from '../../../../scripts/renderer-csp-dev'

const rendererRoot = join(__dirname, '../..')
const html = readFileSync(join(rendererRoot, 'index.html'), 'utf8')
const policy = html.slice(html.indexOf('content="default-src'))
const directive = (name: string, text = policy): string => {
  const start = text.indexOf(`${name} `)
  return text.slice(start, text.indexOf(';', start)).trim()
}
const connectSrc = directive('connect-src')
const scriptSrc = directive('script-src')
const remoteHosts = (d: string): string[] =>
  d
    .split(/\s+/)
    .slice(1)
    .filter((t) => /^https?:/.test(t))

describe('renderer CSP connect-src (packaged)', () => {
  it('names no remote host: no provider, Dust, Hugging Face or jsDelivr', () => {
    expect(remoteHosts(connectSrc)).toEqual([])
    expect(connectSrc).not.toMatch(/huggingface|hf\.co|jsdelivr/)
  })

  it('keeps the local origins the bundled Whisper path uses', () => {
    expect(connectSrc).toContain("'self'")
    expect(connectSrc).toContain('asr-model:')
  })

  it('script-src names no remote host', () => {
    expect(remoteHosts(scriptSrc)).toEqual([])
    expect(scriptSrc).not.toMatch(/huggingface|hf\.co|jsdelivr/)
    expect(scriptSrc).toContain("'self'")
  })

  it('no HTML entry point allows Hugging Face or jsDelivr', () => {
    const entries = readdirSync(rendererRoot).filter((f) => f.endsWith('.html'))
    expect(entries.length).toBeGreaterThanOrEqual(7)
    for (const f of entries) {
      const text = readFileSync(join(rendererRoot, f), 'utf8')
      const csp = text.slice(text.indexOf('http-equiv="Content-Security-Policy"'))
      expect(csp.slice(0, csp.indexOf('/>')), f).not.toMatch(/huggingface|hf\.co|jsdelivr/)
    }
  })
})

describe('renderer CSP dev relaxation', () => {
  it('adds the remote model hosts to connect-src only through the dev transform', () => {
    const dev = withDevRemoteModelHosts(html)
    const devPolicy = dev.slice(dev.indexOf('content="default-src'))
    expect(remoteHosts(directive('connect-src', devPolicy)).sort()).toEqual([...DEV_REMOTE_MODEL_HOSTS].sort())
  })

  it('leaves script-src and worker-src untouched', () => {
    const dev = withDevRemoteModelHosts(html)
    const devPolicy = dev.slice(dev.indexOf('content="default-src'))
    expect(directive('script-src', devPolicy)).toBe(scriptSrc)
    expect(directive('worker-src', devPolicy)).toBe(directive('worker-src'))
  })
})
