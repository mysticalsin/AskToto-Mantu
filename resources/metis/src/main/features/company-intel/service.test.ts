import { describe, expect, it, vi } from 'vitest'
import { createCompanyIntel } from './service'
import { createIntelPipeline } from './pipeline'

const NOW = Date.parse('2026-11-25T12:00:00Z')
const GDELT = JSON.stringify({ articles: [{ url: 'https://www.reuters.com/a', title: 'Acme opens Lyon office', seendate: '20261112T080000Z', domain: 'reuters.com' }] })

function setup(over: { coach?: boolean; on?: string[]; body?: string } = {}) {
  const calls: string[] = []
  const fetchFn = vi.fn(async (url: string) => {
    calls.push(url)
    return { status: 200, headers: { get: () => null }, text: async () => over.body ?? GDELT }
  })
  const pipeline = createIntelPipeline({
    settings: () => ({ liveCoach: over.coach ?? true, companyIntelSources: Object.fromEntries((over.on ?? ['gdelt-news']).map((i) => [i, true])), companyIntelFeeds: [] }),
    fetchFn,
    now: () => NOW
  })
  const intel = createCompanyIntel({ pipeline, ownDomains: () => ['mantu.com'] })
  return { intel, calls, fetchFn }
}

const meeting = { title: 'Acme x Mantu', attendeeDomains: ['ann@acme.com', 'bob@mantu.com'] }

describe('company intel service', () => {
  it('pre-call: resolves the company from the calendar event and fetches once', async () => {
    const t = setup()
    const brief = await t.intel.prefetch(meeting)
    expect(brief?.company).toBe('Acme')
    expect(brief?.bullets[0]?.sourceName).toBe('Reuters')
    expect(t.calls).toHaveLength(1)
    expect(t.calls[0]).not.toMatch(/mantu|bob|ann@/i)
  })
  it('pre-call: nothing is fetched when the coach is off or no source is on', async () => {
    const a = setup({ coach: false })
    expect(await a.intel.prefetch(meeting)).toBeNull()
    const b = setup({ on: [] })
    expect(await b.intel.prefetch(meeting)).toBeNull()
    expect(a.fetchFn).not.toHaveBeenCalled()
    expect(b.fetchFn).not.toHaveBeenCalled()
  })
  it('in a call: answers from what the pre-call fetched, with no network call', async () => {
    const t = setup()
    await t.intel.prefetch(meeting)
    const before = t.fetchFn.mock.calls.length
    expect(t.intel.cues({ mentions: [] })?.bullets).toHaveLength(1)
    expect(t.fetchFn.mock.calls.length).toBe(before)
  })
  it('in a call: with no pre-call and no certain company there is nothing, and nothing is fetched', async () => {
    const t = setup()
    expect(t.intel.cues({ mentions: ['Hooli Inc'] })).toBeNull()
    expect(t.fetchFn).not.toHaveBeenCalled()
  })
  it('in a call: a company heard that the calendar title agrees with is fetched in the background, never awaited', async () => {
    const t = setup()
    await t.intel.prefetch({ title: 'Intro call with Acme Inc', attendeeDomains: [] })
    expect(t.fetchFn).not.toHaveBeenCalled()
    expect(t.intel.cues({ mentions: ['Acme Inc'] })).toBeNull()
    await vi.waitFor(() => expect(t.fetchFn).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(t.intel.cues({ mentions: ['Acme Inc'] })?.bullets).toHaveLength(1))
    expect(t.fetchFn).toHaveBeenCalledTimes(1)
  })
  it('a new meeting forgets the old one', async () => {
    const t = setup()
    await t.intel.prefetch(meeting)
    t.intel.reset()
    expect(t.intel.cues({ mentions: [] })).toBeNull()
  })
  it('test with a company: the name is the only input, off and unclear are told apart', async () => {
    const t = setup()
    expect(await t.intel.test('Acme')).toMatchObject({ kind: 'ready' })
    expect(await t.intel.test('ann@acme.com')).toEqual({ kind: 'unclear', brief: null })
    expect((await setup({ on: [] }).intel.test('Acme')).kind).toBe('off')
    expect((await setup({ body: JSON.stringify({ articles: [] }) }).intel.test('Acme')).kind).toBe('empty')
  })
  it('lists every source with its tier, off unless switched on', () => {
    const rows = setup({ on: ['wikipedia'] }).intel.sources()
    expect(rows.find((r) => r.id === 'wikipedia')).toMatchObject({ tier: 'C', allowed: true, slot: false })
    expect(rows.filter((r) => r.allowed).map((r) => r.id)).toEqual(['wikipedia'])
    expect(rows.find((r) => r.id === 'crunchbase')).toMatchObject({ slot: true, needsKey: true, allowed: false })
  })
  it('nothing from the meeting but the company leaves: title, addresses and spoken words are never in a request', async () => {
    const t = setup({ on: ['gdelt-news', 'wikipedia', 'publisher-feeds', 'company-newsroom'], body: '{}' })
    await t.intel.prefetch({ title: 'Acme x Mantu: pricing 40000 euros confidential', attendeeDomains: ['ann.lee@acme.com', 'bob@mantu.com'], participantNames: ['Ann Lee'] })
    t.intel.cues({ mentions: ['Acme Inc'] })
    await new Promise((r) => setTimeout(r, 20))
    expect(t.calls.length).toBeGreaterThan(0)
    const wire = t.calls.join('\n').toLowerCase()
    for (const secret of ['ann.lee', 'ann%20lee', '40000', 'pricing', 'confidential', 'mantu', 'bob']) expect(wire).not.toContain(secret)
  })
  it('test: a typed name alone finds the newsroom (its .com), even when the main site hangs, and cites the items', async () => {
    const RSS = '<rss><channel><item><title>Microsoft opens Paris hub</title><link>https://news.microsoft.com/source/p</link><pubDate>Mon, 23 Nov 2026 19:37:01 +0000</pubDate></item></channel></rss>'
    const HTML = '<link rel="alternate" type="application/rss+xml" href="https://news.microsoft.com/source/feed/">'
    const calls: string[] = []
    const fetchFn = vi.fn(async (url: string, init: { signal?: AbortSignal }) => {
      calls.push(url)
      const ok = (body: string) => ({ status: 200, headers: { get: () => null }, text: async () => body })
      if (url === 'https://news.microsoft.com/') return ok(HTML)
      if (url.includes('news.microsoft.com/source/feed')) return ok(RSS)
      await new Promise((_, rej) => init.signal?.addEventListener('abort', () => rej(new Error('aborted'))))
      return ok('')
    })
    const pipeline = createIntelPipeline({ settings: () => ({ liveCoach: true, companyIntelSources: { 'company-newsroom': true }, companyIntelFeeds: [] }), fetchFn, now: () => NOW })
    const intel = createCompanyIntel({ pipeline, ownDomains: () => [] })
    const t0 = Date.now()
    const reply = await intel.test('Microsoft')
    expect(Date.now() - t0).toBeLessThan(5000)
    expect(reply.kind).toBe('ready')
    expect(reply.brief?.bullets[0]).toMatchObject({ text: 'Microsoft opens Paris hub', sourceName: 'Microsoft newsroom' })
    expect(calls.every((u) => new URL(u).hostname.endsWith('microsoft.com'))).toBe(true)
  }, 8000)
  it('test: says which source failed when nothing could be reached', async () => {
    const fetchFn = vi.fn(async () => {
      throw new Error('offline')
    })
    const pipeline = createIntelPipeline({ settings: () => ({ liveCoach: true, companyIntelSources: { 'company-newsroom': true }, companyIntelFeeds: [] }), fetchFn, now: () => NOW })
    const reply = await createCompanyIntel({ pipeline, ownDomains: () => [] }).test('Microsoft')
    expect(reply).toEqual({ kind: 'empty', brief: null, failed: ['Company newsroom'] })
  })
})

