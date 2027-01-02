import { describe, expect, it, vi } from 'vitest'
import { createCompanyIntel } from './service'
import { createIntelPipeline } from './pipeline'

const NOW = Date.parse('2026-11-25T12:00:00Z')
const GDELT = JSON.stringify({
  articles: [
    {
      url: 'https://www.reuters.com/a',
      title: 'Acme opens Lyon office',
      seendate: '20261112T080000Z',
      domain: 'reuters.com'
    }
  ]
})

function setup(over: { coach?: boolean; on?: string[]; body?: string } = {}) {
  const calls: string[] = []
  const fetchFn = vi.fn(async (url: string) => {
    calls.push(url)
    return { status: 200, headers: { get: () => null }, text: async () => over.body ?? GDELT }
  })
  const pipeline = createIntelPipeline({
    settings: () => ({
      liveCoach: over.coach ?? true,
      companyIntelSources: Object.fromEntries((over.on ?? ['gdelt-news']).map((i) => [i, true])),
      companyIntelFeeds: []
    }),
    fetchFn,
    now: () => NOW
  })
  const intel = createCompanyIntel({ pipeline, ownDomains: () => ['mantu.com'] })
  return { intel, calls, fetchFn, pipeline }
}

const START = Date.parse('2026-11-25T14:00:00Z')
const meeting = { startMs: START, title: 'Acme x Mantu', attendeeDomains: ['ann@acme.com', 'bob@mantu.com'] }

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
    expect(t.intel.cues({ meetingStartedAt: START, mentions: [] })?.bullets).toHaveLength(1)
    expect(t.fetchFn.mock.calls.length).toBe(before)
  })
  it('in a call: with no pre-call and no certain company there is nothing, and nothing is fetched', async () => {
    const t = setup()
    expect(t.intel.cues({ meetingStartedAt: START, mentions: ['Hooli Inc'] })).toBeNull()
    expect(t.fetchFn).not.toHaveBeenCalled()
  })
  it('in a call: a company heard that the calendar title agrees with is fetched in the background, never awaited', async () => {
    const t = setup()
    await t.intel.prefetch({ startMs: START, title: 'Intro call with Acme Inc', attendeeDomains: [] })
    expect(t.fetchFn).not.toHaveBeenCalled()
    expect(t.intel.cues({ meetingStartedAt: START, mentions: ['Acme Inc'] })).toBeNull()
    await vi.waitFor(() => expect(t.fetchFn).toHaveBeenCalledTimes(1))
    await vi.waitFor(() =>
      expect(t.intel.cues({ meetingStartedAt: START, mentions: ['Acme Inc'] })?.bullets).toHaveLength(1)
    )
    expect(t.fetchFn).toHaveBeenCalledTimes(1)
  })
  it('a new meeting forgets the old one', async () => {
    const t = setup()
    await t.intel.prefetch(meeting)
    t.intel.reset()
    expect(t.intel.cues({ meetingStartedAt: START, mentions: [] })).toBeNull()
  })
  it('in a call: another meeting never reads the prefetched brief (an ad-hoc Listen, the next call)', async () => {
    const t = setup()
    await t.intel.prefetch(meeting)
    expect(t.intel.cues({ meetingStartedAt: START + 3_600_000, mentions: [] })).toBeNull()
    expect(t.intel.cues({ meetingStartedAt: START, mentions: [] })?.bullets).toHaveLength(1)
  })
  it('sign-out or a changed owner clears the meeting, the company and everything fetched', async () => {
    const t = setup()
    await t.intel.prefetch(meeting)
    const forget = vi.spyOn(t.pipeline, 'forget')
    t.intel.reset()
    expect(t.intel.held()).toBeNull()
    expect(t.intel.cues({ meetingStartedAt: START, mentions: [] })).toBeNull()
    // The fetched briefs go too, not only the pointer to them.
    expect(forget).toHaveBeenCalledTimes(1)
  })
  it("the end of that meeting's recording clears it, but another recording ending leaves it", async () => {
    const t = setup()
    await t.intel.prefetch(meeting)
    t.intel.end(START + 3_600_000)
    t.intel.end(null)
    expect(t.intel.cues({ meetingStartedAt: START, mentions: [] })).not.toBeNull()
    t.intel.end(START)
    expect(t.intel.cues({ meetingStartedAt: START, mentions: [] })).toBeNull()
    expect(t.intel.held()).toBeNull()
  })
  it('in a call: only a name in the form the page extracts (a legal ending) can become the company', async () => {
    const t = setup()
    await t.intel.prefetch({ startMs: START, title: 'Intro call with Acme', attendeeDomains: [] })
    // "acme" alone, or in a sentence, is not an extracted mention: it is never resolved nor looked up.
    expect(t.intel.cues({ meetingStartedAt: START, mentions: ['acme', 'we should talk to Acme about it'] })).toBeNull()
    await new Promise((r) => setTimeout(r, 20))
    expect(t.fetchFn).not.toHaveBeenCalled()
  })
  it('test: SEC on without an admin contact says it needs one', async () => {
    const quiet = setup({ on: ['sec-edgar'], body: '{}' })
    expect(await quiet.intel.test('Microsoft')).toEqual({
      kind: 'empty',
      brief: null,
      needsContact: true,
      unasked: true
    })
    expect(quiet.fetchFn).not.toHaveBeenCalled()
    expect(await setup({ on: ['gdelt-news'], body: JSON.stringify({ articles: [] }) }).intel.test('Acme')).toEqual({
      kind: 'empty',
      brief: null
    })
  })
  it('test with a company: the name is the only input, off and unclear are told apart', async () => {
    const t = setup()
    expect(await t.intel.test('Acme')).toMatchObject({ kind: 'ready' })
    expect(await t.intel.test('ann@acme.com')).toEqual({ kind: 'unclear', brief: null })
    expect((await setup({ on: [] }).intel.test('Acme')).kind).toBe('off')
    expect((await setup({ body: JSON.stringify({ articles: [] }) }).intel.test('Acme')).kind).toBe('empty')
  })
  it('test with a company: runs enabled sources in Settings even while liveCoach is off, while prefetch stays quiet', async () => {
    const t = setup({ coach: false, on: ['gdelt-news'] })
    expect(await t.intel.prefetch(meeting)).toBeNull()
    expect(t.fetchFn).not.toHaveBeenCalled()
    const reply = await t.intel.test('Acme')
    expect(reply.kind).toBe('ready')
    expect(reply.brief?.bullets[0]?.sourceName).toBe('Reuters')
    // Cached preview is still invisible to live calls while liveCoach is off.
    expect(
      t.pipeline.cached({ name: 'Acme', domain: 'acme.com', country: null, ticker: null, confidence: 1 })
    ).toBeNull()
  })
  it('test: Wikipedia falls back to company search when the exact title is a non-company or disambiguation page', async () => {
    const fetchFn = vi.fn(async (url: string) => {
      const ok = (body: unknown) => ({
        status: 200,
        headers: { get: () => null },
        text: async () => JSON.stringify(body)
      })
      if (url.includes('/page/summary/Apple?')) {
        return ok({
          type: 'standard',
          title: 'Apple',
          description: 'Edible fruit',
          extract: 'An apple is a round, edible fruit.'
        })
      }
      if (url.includes('/w/api.php?') && url.includes('Apple')) {
        return ok({ query: { search: [{ title: 'Apple Inc.' }, { title: 'Apple pie' }] } })
      }
      if (url.includes('/page/summary/Apple_Inc.?')) {
        return ok({
          type: 'standard',
          title: 'Apple Inc.',
          description: 'American multinational technology company',
          extract: 'Apple Inc. is an American multinational technology company headquartered in Cupertino.',
          content_urls: { desktop: { page: 'https://en.wikipedia.org/wiki/Apple_Inc.' } }
        })
      }
      return { status: 404, headers: { get: () => null }, text: async () => '' }
    })
    const pipeline = createIntelPipeline({
      settings: () => ({ liveCoach: false, companyIntelSources: { wikipedia: true }, companyIntelFeeds: [] }),
      fetchFn,
      now: () => NOW
    })
    const reply = await createCompanyIntel({ pipeline, ownDomains: () => [] }).test('Apple')
    expect(reply.kind).toBe('ready')
    expect(reply.brief?.bullets[0]).toMatchObject({
      sourceName: 'Wikipedia',
      text: expect.stringContaining('Apple Inc.')
    })
  })
  it('test: company newsroom falls back to official site metadata when no RSS feed is advertised', async () => {
    const fetchFn = vi.fn(async (url: string) => {
      if (url === 'https://mantu.com/') {
        return {
          status: 200,
          headers: { get: () => null },
          text: async () =>
            '<html><head><title>Mantu - Independent consulting group</title><meta name="description" content="Mantu is an independent international consulting group providing advisory and technology services worldwide."></head><body></body></html>'
        }
      }
      return { status: 404, headers: { get: () => null }, text: async () => '' }
    })
    const pipeline = createIntelPipeline({
      settings: () => ({ liveCoach: false, companyIntelSources: { 'company-newsroom': true }, companyIntelFeeds: [] }),
      fetchFn,
      now: () => NOW
    })
    const reply = await createCompanyIntel({ pipeline, ownDomains: () => [] }).test('Mantu')
    expect(reply.kind).toBe('ready')
    expect(reply.brief?.bullets[0]).toMatchObject({
      sourceName: 'Mantu website',
      url: 'https://mantu.com/'
    })
  })
  it('lists every source with its tier, off unless switched on', () => {
    const rows = setup({ on: ['wikipedia'] }).intel.sources()
    expect(rows.find((r) => r.id === 'wikipedia')).toMatchObject({ tier: 'C', allowed: true, slot: false })
    expect(rows.filter((r) => r.allowed).map((r) => r.id)).toEqual(['wikipedia'])
    expect(rows.find((r) => r.id === 'crunchbase')).toMatchObject({ slot: true, needsKey: true, allowed: false })
  })
  it('nothing from the meeting but the company leaves: title, addresses and spoken words are never in a request', async () => {
    const t = setup({ on: ['gdelt-news', 'wikipedia', 'publisher-feeds', 'company-newsroom'], body: '{}' })
    await t.intel.prefetch({
      startMs: START,
      title: 'Acme x Mantu: pricing 40000 euros confidential',
      attendeeDomains: ['ann.lee@acme.com', 'bob@mantu.com'],
      participantNames: ['Ann Lee']
    })
    t.intel.cues({ meetingStartedAt: START, mentions: ['Acme Inc'] })
    await new Promise((r) => setTimeout(r, 20))
    expect(t.calls.length).toBeGreaterThan(0)
    const wire = t.calls.join('\n').toLowerCase()
    for (const secret of ['ann.lee', 'ann%20lee', '40000', 'pricing', 'confidential', 'mantu', 'bob'])
      expect(wire).not.toContain(secret)
  })
  it('test: a typed name alone finds the newsroom (its .com), even when the main site hangs, and cites the items', async () => {
    const RSS =
      '<rss><channel><item><title>Microsoft opens Paris hub</title><link>https://news.microsoft.com/source/p</link><pubDate>Mon, 23 Nov 2026 19:37:01 +0000</pubDate></item></channel></rss>'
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
    const pipeline = createIntelPipeline({
      settings: () => ({ liveCoach: true, companyIntelSources: { 'company-newsroom': true }, companyIntelFeeds: [] }),
      fetchFn,
      now: () => NOW
    })
    const intel = createCompanyIntel({ pipeline, ownDomains: () => [] })
    const t0 = Date.now()
    const reply = await intel.test('Microsoft')
    expect(Date.now() - t0).toBeLessThan(5000)
    expect(reply.kind).toBe('ready')
    expect(reply.brief?.bullets[0]).toMatchObject({
      text: 'Microsoft opens Paris hub',
      sourceName: 'Microsoft newsroom'
    })
    expect(calls.every((u) => new URL(u).hostname.endsWith('microsoft.com'))).toBe(true)
  }, 8000)
  it('test: says which source failed when nothing could be reached', async () => {
    const fetchFn = vi.fn(async () => {
      throw new Error('offline')
    })
    const pipeline = createIntelPipeline({
      settings: () => ({ liveCoach: true, companyIntelSources: { 'company-newsroom': true }, companyIntelFeeds: [] }),
      fetchFn,
      now: () => NOW
    })
    const reply = await createCompanyIntel({ pipeline, ownDomains: () => [] }).test('Microsoft')
    expect(reply).toEqual({ kind: 'empty', brief: null, failed: ['Company newsroom'] })
  })
  it('a summarise that never resolves still returns the cited headlines within the deadline, including a lookup that joined it', async () => {
    const fetchFn = vi.fn(async () => ({ status: 200, headers: { get: () => null }, text: async () => GDELT }))
    const pipeline = createIntelPipeline({
      settings: () => ({ liveCoach: true, companyIntelSources: { 'gdelt-news': true }, companyIntelFeeds: [] }),
      fetchFn,
      now: () => NOW,
      summarise: () => new Promise<string>(() => undefined),
      summariseTimeoutMs: 30
    })
    const company = { name: 'Acme', domain: 'acme.com', country: null, ticker: null, confidence: 1 }
    const started = Date.now()
    const winner = await Promise.race([
      Promise.all([pipeline.lookup(company), pipeline.lookup(company)]).then(([a, b]) => ({
        late: false as const,
        a,
        b
      })),
      new Promise<{ late: true }>((resolve) => setTimeout(() => resolve({ late: true }), 250))
    ])
    expect(winner.late).toBe(false)
    expect(Date.now() - started).toBeLessThan(250)
    if (winner.late) return
    expect(winner.a?.bullets[0]).toMatchObject({
      text: 'Acme opens Lyon office',
      sourceName: 'Reuters',
      url: 'https://www.reuters.com/a',
      tip: ''
    })
    expect(winner.b).toEqual(winner.a)
  })
  it('test: every source that times out is named, and the reply says it timed out', async () => {
    const fetchFn = vi.fn(async (_url: string, init: { signal?: AbortSignal }) => {
      await new Promise((_, reject) => {
        if (init.signal?.aborted) reject(new Error('aborted'))
        else init.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      })
      return { status: 200, headers: { get: () => null }, text: async () => '' }
    })
    const pipeline = createIntelPipeline({
      settings: () => ({
        liveCoach: true,
        companyIntelSources: {
          'company-newsroom': true,
          'sec-edgar': true,
          'gdelt-news': true,
          'publisher-feeds': true,
          wikipedia: true
        },
        companyIntelFeeds: []
      }),
      contact: () => 'it@example.org',
      fetchFn,
      now: () => NOW,
      timeoutMs: 40
    })
    const reply = await createCompanyIntel({ pipeline, ownDomains: () => [] }).test('Acme')
    expect(reply).toEqual({
      kind: 'empty',
      brief: null,
      failed: [
        'Company newsroom',
        'SEC filings (EDGAR)',
        'News mentions (GDELT)',
        'Publisher feeds',
        'Wikipedia profile'
      ],
      timedOut: true
    })
  })
})

describe('company intel binds a live recording to the calendar window', () => {
  const END = START + 30 * 60_000
  const JOIN = START + 7_000
  const EARLY = START - 90_000
  const EARLY_EDGE = START - 2 * 60_000
  const TOO_EARLY = START - 2 * 60_000 - 1
  const LATER = START + 5 * 60_000
  const AT_END = END
  const booked = { ...meeting, endMs: END }

  it('answers from the prefetch when Listen starts during the meeting, including a slightly early join', async () => {
    const live = setup()
    await live.intel.prefetch(booked)
    expect(live.intel.cues({ meetingStartedAt: JOIN, mentions: [] })?.company).toBe('Acme')
    const early = setup()
    await early.intel.prefetch(booked)
    expect(early.intel.cues({ meetingStartedAt: EARLY, mentions: [] })?.company).toBe('Acme')
    const edge = setup()
    await edge.intel.prefetch(booked)
    expect(edge.intel.cues({ meetingStartedAt: EARLY_EDGE, mentions: [] })?.company).toBe('Acme')
  })

  it('keeps a second recording from the brief once one recording is bound', async () => {
    const t = setup()
    await t.intel.prefetch(booked)
    expect(t.intel.cues({ meetingStartedAt: JOIN, mentions: [] })?.company).toBe('Acme')
    expect(t.intel.cues({ meetingStartedAt: LATER, mentions: [] })).toBeNull()
    expect(t.intel.cues({ meetingStartedAt: JOIN, mentions: [] })?.company).toBe('Acme')
  })

  it('does not bind a recording outside the window, so a later in-window Listen still can', async () => {
    const t = setup()
    await t.intel.prefetch(booked)
    expect(t.intel.cues({ meetingStartedAt: TOO_EARLY, mentions: [] })).toBeNull()
    expect(t.intel.cues({ meetingStartedAt: AT_END, mentions: [] })).toBeNull()
    expect(t.intel.cues({ meetingStartedAt: JOIN, mentions: [] })?.company).toBe('Acme')
  })

  it('clears the prefetch when the bound recording ends, and leaves it when another recording ends', async () => {
    const t = setup()
    await t.intel.prefetch(booked)
    expect(t.intel.cues({ meetingStartedAt: JOIN, mentions: [] })?.company).toBe('Acme')
    t.intel.end(LATER)
    t.intel.end(null)
    expect(t.intel.cues({ meetingStartedAt: JOIN, mentions: [] })?.company).toBe('Acme')
    t.intel.end(JOIN)
    expect(t.intel.cues({ meetingStartedAt: JOIN, mentions: [] })).toBeNull()
    expect(t.intel.held()).toBeNull()
  })

  it('a new prefetch drops the previous recording bind', async () => {
    const t = setup()
    await t.intel.prefetch(booked)
    t.intel.cues({ meetingStartedAt: JOIN, mentions: [] })
    const nextStart = END + 60_000
    await t.intel.prefetch({ ...meeting, startMs: nextStart, endMs: nextStart + 30 * 60_000 })
    expect(t.intel.cues({ meetingStartedAt: JOIN, mentions: [] })).toBeNull()
    expect(t.intel.cues({ meetingStartedAt: nextStart + 5_000, mentions: [] })?.company).toBe('Acme')
  })

  it('refuses the calendar start once another recording is bound, and that start still ends the meeting', async () => {
    const t = setup()
    await t.intel.prefetch(booked)
    expect(t.intel.cues({ meetingStartedAt: JOIN + 0.9, mentions: [] })?.company).toBe('Acme')
    expect(t.intel.cues({ meetingStartedAt: START, mentions: [] })).toBeNull()
    expect(t.intel.cues({ meetingStartedAt: LATER, mentions: [] })).toBeNull()
    t.intel.end(START)
    expect(t.intel.cues({ meetingStartedAt: START, mentions: [] })).toBeNull()
    expect(t.intel.held()).toBeNull()
  })
})
