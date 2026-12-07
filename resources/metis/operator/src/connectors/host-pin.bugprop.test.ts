import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { CONNECTOR_CATALOG } from './catalog'
import {
  canonicalHost,
  catalogAllows,
  describePin,
  dynamicsScopeAllowed,
  manualRedirectStatus
} from './host-pin'

const SEED = 20261129

function pinAllows(host: string, pin: { exact: string[]; suffix: string[] }): boolean {
  if (pin.exact.includes(host)) return true
  return pin.suffix.some((suffix) => host === suffix || host.endsWith(`.${suffix}`))
}

describe('connector calls stay on the pinned host (0f50c64a, 932cef4e)', () => {
  it('status 0 and an opaque redirect are redirects; anything else follows the status', () => {
    expect(manualRedirectStatus({ status: 0, type: 'default' })).toBe(302)
    expect(manualRedirectStatus({ status: 200, type: 'opaqueredirect' })).toBe(302)
    fc.assert(
      fc.property(
        fc.integer({ min: -1, max: 599 }),
        fc.constantFrom(
          'basic' as const,
          'default' as const,
          'cors' as const,
          'error' as const,
          'opaqueredirect' as const
        ),
        (status, type) => {
          const got = manualRedirectStatus({ status, type })
          if (type === 'opaqueredirect' || status === 0) expect(got).toBe(302)
          else if (status >= 300 && status < 400) expect(got).toBe(status)
          else expect(got).toBeNull()
        }
      ),
      { seed: SEED, numRuns: 200 }
    )
  })

  it('a canonical host is https, port 443, and has no userinfo, backslash, or address', () => {
    expect(canonicalHost('https://example.com/a').ok).toBe(true)
    expect(canonicalHost('https://example.com:443/a')).toEqual({ ok: true, host: 'example.com' })
    expect(canonicalHost('https://Example.COM./a')).toEqual({ ok: true, host: 'example.com' })
    for (const raw of ['', 'not a url', 'http://example.com/', 'https://user:pw@example.com/']) {
      expect(canonicalHost(raw).ok).toBe(false)
    }
    expect(canonicalHost('https://example.com:8443/').ok).toBe(false)
    expect(canonicalHost('https://127.0.0.1/').ok).toBe(false)
    expect(canonicalHost('https://[::1]/').ok).toBe(false)
    expect(canonicalHost('https://exa\\mple.com/').ok).toBe(false)
    fc.assert(
      fc.property(
        fc.constantFrom('https', 'http'),
        fc.constantFrom('', 'user:pw@'),
        fc.constantFrom('example.com', 'Example.COM.', '127.0.0.1', '[::1]'),
        fc.constantFrom('', ':443', ':8443'),
        (scheme, userinfo, host, port) => {
          const raw = `${scheme}://${userinfo}${host}${port}/a`
          const got = canonicalHost(raw)
          const address = host === '127.0.0.1' || host === '[::1]'
          const accepted = scheme === 'https' && userinfo === '' && !address && port !== ':8443'
          if (!accepted) {
            expect(got.ok).toBe(false)
            return
          }
          expect(got).toEqual({ ok: true, host: 'example.com' })
        }
      ),
      { seed: SEED, numRuns: 200 }
    )
    fc.assert(
      fc.property(fc.string({ maxLength: 60 }), (raw) => {
        const got = canonicalHost(raw)
        if (!got.ok) return
        expect(got.host).toBe(got.host.toLowerCase())
        expect(got.host.endsWith('.')).toBe(false)
        expect(got.host.includes(':')).toBe(false)
        expect(/^\d{1,3}(?:\.\d{1,3}){3}$/.test(got.host)).toBe(false)
        expect(raw.includes('\\')).toBe(false)
        const url = new URL(raw)
        expect(url.protocol).toBe('https:')
        expect(url.username).toBe('')
        expect(url.password).toBe('')
        expect(url.port === '' || url.port === '443').toBe(true)
      }),
      { seed: SEED, numRuns: 200 }
    )
  })

  it('an unknown kind fails closed, and a pinned kind rejects anything off its pin', () => {
    fc.assert(
      fc.property(fc.string({ minLength: 0, maxLength: 24 }), (kind) => {
        if (kind in CONNECTOR_CATALOG) return
        expect(catalogAllows(kind, 'https://example.com/a')).toBe(false)
      }),
      { seed: SEED, numRuns: 200 }
    )
    for (const kind of Object.keys(CONNECTOR_CATALOG)) {
      const pin = describePin(kind)
      if (pin.mode !== 'pinned') continue
      expect(catalogAllows(kind, 'https://user:pw@example.com/a')).toBe(false)
      expect(catalogAllows(kind, 'http://example.com/a')).toBe(false)
      expect(catalogAllows(kind, '')).toBe(false)
      if (pin.exact.length === 0 && pin.suffix.length === 0) {
        expect(catalogAllows(kind, 'https://example.com/a')).toBe(false)
        continue
      }
      const outside = 'not-a-catalog-host.example'
      expect(catalogAllows(kind, `https://${outside}/x`)).toBe(pinAllows(outside, pin))
      const exact = pin.exact[0]
      if (exact) expect(catalogAllows(kind, `https://${exact}/x`)).toBe(true)
    }
  })

  it('a Dynamics scope must be the same https host as the org, on a listed suffix', () => {
    expect(dynamicsScopeAllowed('http://example.com/a', 'http://example.com/b')).toBe(false)
    expect(dynamicsScopeAllowed('https://one.example/a', 'https://two.example/b')).toBe(false)
    expect(dynamicsScopeAllowed('', '')).toBe(false)
    const pin = describePin('dynamics365')
    expect(pin.mode).toBe('pinned')
    if (pin.mode !== 'pinned') return
    const suffix = pin.suffix[0]
    expect(suffix).toBeTruthy()
    if (!suffix) return
    const host = `tenant.${suffix}`
    expect(dynamicsScopeAllowed(`https://${host}/org`, `https://${host}/scope`)).toBe(true)
    expect(dynamicsScopeAllowed(`https://${host}/org`, `https://other.${suffix}/scope`)).toBe(false)
  })
})
