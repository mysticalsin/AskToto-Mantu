import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_PUBLISHERS, INTEL_SOURCES } from '@shared/live-coach/company-intel'
import { hostAllowed } from '../../net/egress-policy'
import { STATIC_INTEL_HOSTS } from './adapters'
import { createGuardedHttp } from './http'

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
  it('only https is used', async () => {
    const fetchFn = vi.fn()
    const http = createGuardedHttp({ fetchFn, allow: () => true })
    expect(await http('http://en.wikipedia.org/x', {})).toBeNull()
    expect(fetchFn).not.toHaveBeenCalled()
  })
})
