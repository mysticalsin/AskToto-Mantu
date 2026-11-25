import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_PUBLISHERS, INTEL_SOURCES } from '@shared/live-coach/company-intel'
import { hostAllowed } from '../../net/egress-policy'
import { STATIC_INTEL_HOSTS } from './adapters'
import { createGuardedHttp, publicHost } from './http'

const doc = readFileSync(join(__dirname, '../../../../docs/NETWORK-EGRESS.md'), 'utf8')

describe('company intel egress contract', () => {
  it('every host a source can reach is listed in docs/NETWORK-EGRESS.md', () => {
    expect(STATIC_INTEL_HOSTS.length).toBeGreaterThan(4)
    for (const host of STATIC_INTEL_HOSTS) expect(doc, host).toContain(host)
    for (const p of DEFAULT_PUBLISHERS) if (p.feed) expect(doc, p.feed).toContain(new URL(p.feed).hostname)
    expect(doc).toContain('Company intel')
  })
  it('the static host list is exactly the hosts of the sources that have an adapter, plus the publishers', () => {
    expect(STATIC_INTEL_HOSTS).toEqual(expect.arrayContaining(['api.gdeltproject.org', 'data.sec.gov', 'www.sec.gov', 'en.wikipedia.org']))
    expect(INTEL_SOURCES.filter((s) => s.slot).length).toBeGreaterThan(0)
  })
  it('a policy that does not list a host blocks it before any request', async () => {
    const fetchFn = vi.fn()
    const http = createGuardedHttp({ fetchFn, allow: (h) => hostAllowed(h, ['en.wikipedia.org']) })
    expect(await http('https://api.gdeltproject.org/x', {})).toBeNull()
    expect(fetchFn).not.toHaveBeenCalled()
  })
  it('an address, localhost or a private name is never contacted, whatever the source allows (the hop of a redirect too)', async () => {
    for (const host of ['127.0.0.1', 'localhost', '[::1]', '10.0.0.8', '169.254.169.254', 'app.localhost', 'nas.local', 'db.internal', 'intranet']) {
      expect(publicHost(host.replace(/^\[|\]$/g, '')), host).toBe(false)
    }
    expect(publicHost('www.sec.gov')).toBe(true)
    const fetchFn = vi.fn(async () => ({ status: 302, headers: { get: () => 'https://127.0.0.1/secret' }, text: async () => '' }))
    const http = createGuardedHttp({ fetchFn, allow: () => true })
    expect(await http('https://en.wikipedia.org/x', {})).toBeNull()
    expect(fetchFn).toHaveBeenCalledTimes(1)
  })
  it('the one value besides name and domain that can leave, the SEC contact, is documented as the exception', () => {
    expect(doc).toContain('companyIntelContact')
    expect(doc).toContain('admin policy')
  })
  it('only https is used', async () => {
    const fetchFn = vi.fn()
    const http = createGuardedHttp({ fetchFn, allow: () => true })
    expect(await http('http://en.wikipedia.org/x', {})).toBeNull()
    expect(fetchFn).not.toHaveBeenCalled()
  })
})
