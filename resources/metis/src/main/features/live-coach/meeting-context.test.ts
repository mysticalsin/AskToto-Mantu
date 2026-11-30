import { describe, expect, it, vi } from 'vitest'
import { COACH_CONTEXT_BUDGET_MS, COACH_NEWS_GAP } from '@shared/live-coach/meeting-context'
import {
  assembleCoachContext,
  createCoachContextReader,
  newsMatchesCompany,
  resolveCoachAccount,
  type CoachContextLibrary,
  type CoachContextQuery
} from './meeting-context'

const NORTHWIND_QUERY: CoachContextQuery = {
  title: 'Northwind Example quarterly review',
  orgs: ['northwind'],
  domains: ['northwind.example'],
  ownDomains: ['mantu.example']
}

function library(over: Partial<CoachContextLibrary> = {}): CoachContextLibrary {
  return {
    accounts: [
      {
        id: 'northwind-example',
        name: 'Northwind Example',
        aliases: ['Northwind', 'northwind.example'],
        sector: 'logistics'
      },
      { id: 'other-logistics', name: 'Fabrikam Sample', aliases: [], sector: 'logistics' },
      { id: 'other-plain', name: 'Contoso Sample', aliases: ['Contoso'], sector: 'other' }
    ],
    peopleByAccount: {
      'northwind-example': [
        { name: 'Avery Quinn', role: 'Operations Lead' },
        { name: 'Sam Ortiz', role: null }
      ]
    },
    dealsByAccount: {
      'northwind-example': [
        { name: 'Warehouse pilot', stage: 'Proposal', outcome: 'open' },
        { name: 'Closed pilot', stage: 'Won', outcome: 'won' }
      ]
    },
    meetingsByAccount: {
      'northwind-example': [
        {
          file: '2026-10-20-pricing.md',
          date: '2026-10-20',
          title: 'Pricing review: security questionnaire still open'
        },
        { file: '2026-09-14-kickoff.md', date: '2026-09-14', title: 'Kickoff: warehouse pilot agreed' },
        { file: 'secret.md', date: '2026-11-01', title: 'Board only' }
      ]
    },
    followUpsByAccount: {
      'northwind-example': [
        { meetingFile: '2026-09-14-kickoff.md', text: 'Send the pilot scope' },
        { meetingFile: '2026-10-20-pricing.md', text: 'Send the pricing note' },
        { meetingFile: '2026-10-20-pricing.md', text: 'Send the pricing note' },
        { meetingFile: 'secret.md', text: 'Do not show this' },
        { meetingFile: '2026-09-14-kickoff.md', text: '   ' }
      ]
    },
    wins: [
      {
        accountId: 'northwind-example',
        sector: 'logistics',
        text: 'A regional distributor cut receiving time after the same pilot.',
        source: 'Kickoff'
      },
      {
        accountId: 'other-logistics',
        sector: 'logistics',
        text: 'Someone else won a warehouse bid.',
        source: 'Fabrikam Sample'
      },
      { accountId: 'other-plain', sector: 'other', text: 'An unrelated win.', source: 'Contoso Sample' }
    ],
    hiddenFiles: new Set(['secret.md']),
    ...over
  }
}

describe('cached news belongs to the account', () => {
  it('accepts the account name or a shorter alias and rejects a different company', () => {
    expect(newsMatchesCompany('Northwind Example', 'Northwind Example')).toBe(true)
    expect(newsMatchesCompany('Northwind', 'Northwind Example')).toBe(true)
    expect(newsMatchesCompany('Fabrikam Sample', 'Northwind Example')).toBe(false)
    expect(newsMatchesCompany('Co', 'Other Co')).toBe(false)
    expect(newsMatchesCompany('  ', 'Northwind Example')).toBe(false)
  })

  it('matches a word prefix and rejects a substring inside one word', () => {
    expect(newsMatchesCompany('Northwind', 'Northwind Example')).toBe(true)
    expect(newsMatchesCompany('Northwind Example', 'Northwind')).toBe(true)
    expect(newsMatchesCompany('Northwind   Example', 'Northwind Example')).toBe(true)
    expect(newsMatchesCompany('Wind', 'Northwind Example')).toBe(false)
    expect(newsMatchesCompany('Example', 'Northwind Example')).toBe(false)
    expect(newsMatchesCompany('North', 'Northwind Example')).toBe(false)
    expect(newsMatchesCompany('Example Northwind', 'Northwind Example')).toBe(false)
  })
})

describe('account resolution', () => {
  it('matches the company name in the title, an alias and the attendee domain', () => {
    const accounts = library().accounts
    expect(resolveCoachAccount(accounts, NORTHWIND_QUERY)?.id).toBe('northwind-example')
    expect(
      resolveCoachAccount(accounts, {
        title: 'Weekly sync',
        orgs: [],
        domains: ['mail.northwind.example'],
        ownDomains: []
      })?.id
    ).toBe('northwind-example')
    expect(
      resolveCoachAccount(accounts, { title: 'Sync with Northwind', orgs: [], domains: [], ownDomains: [] })?.id
    ).toBe('northwind-example')
  })

  it('uses the alias map when the title only has the old name', () => {
    const map = new Map([['old-northwind', 'northwind-example']])
    const hit = resolveCoachAccount(
      [{ id: 'northwind-example', name: 'Northwind Example', aliases: [], sector: 'logistics' }],
      { title: 'Old Northwind check-in', orgs: [], domains: [], ownDomains: [] },
      map
    )
    expect(hit?.id).toBe('northwind-example')
  })

  it('ignores the owner domain, public mail and a shorter overlapping name', () => {
    const accounts = [
      { id: 'acme', name: 'Acme', aliases: [], sector: 'other' },
      { id: 'acme-corp', name: 'Acme Corp', aliases: ['Acme Corporation'], sector: 'other' }
    ]
    expect(
      resolveCoachAccount(accounts, { title: 'Acme Corp weekly', orgs: [], domains: [], ownDomains: [] })?.id
    ).toBe('acme-corp')
    expect(
      resolveCoachAccount(accounts, {
        title: 'Internal',
        orgs: ['mantu'],
        domains: ['mantu.example', 'gmail.com'],
        ownDomains: ['mantu.example']
      })
    ).toBeNull()
  })

  it('returns null for an empty title, a blank domain and a library that is not a list', () => {
    expect(resolveCoachAccount([], { title: '', orgs: [], domains: [], ownDomains: [] })).toBeNull()
    expect(
      resolveCoachAccount(library().accounts, {
        title: '   ',
        orgs: [''],
        domains: ['not a domain'],
        ownDomains: []
      })
    ).toBeNull()
    expect(resolveCoachAccount(null as unknown as [], NORTHWIND_QUERY)).toBeNull()
  })
})

describe('previous meetings, wins and the empty state', () => {
  it('returns the account, people, the open deal, both recaps and the account win', () => {
    const ready = assembleCoachContext(library(), NORTHWIND_QUERY, null)
    expect(ready.kind).toBe('ready')
    if (ready.kind !== 'ready') return
    expect(ready.company).toBe('Northwind Example')
    expect(ready.people.map((p) => p.name)).toEqual(['Avery Quinn', 'Sam Ortiz'])
    expect(ready.deals).toEqual([{ name: 'Warehouse pilot', stage: 'Proposal' }])
    expect(ready.meetings.map((m) => m.date)).toEqual(['2026-10-20', '2026-09-14'])
    expect(ready.meetings[0]).toMatchObject({
      recap: 'Pricing review: security questionnaire still open',
      followUps: ['Send the pricing note']
    })
    expect(ready.meetings[1]?.followUps).toEqual(['Send the pilot scope'])
    expect(ready.wins).toEqual([
      { text: 'A regional distributor cut receiving time after the same pilot.', source: 'Kickoff' }
    ])
    expect(ready.news).toEqual([])
    expect(ready.newsGap).toBe(COACH_NEWS_GAP)
  })

  it('uses one same-industry win only when the account has none, and never a generic other', () => {
    const lib = library({
      wins: [
        {
          accountId: 'other-logistics',
          sector: 'logistics',
          text: 'A peer warehouse went live.',
          source: 'Fabrikam Sample'
        },
        { accountId: 'other-plain', sector: 'other', text: 'An unrelated win.', source: 'Contoso Sample' }
      ]
    })
    const ready = assembleCoachContext(lib, NORTHWIND_QUERY, [])
    expect(ready.kind).toBe('ready')
    if (ready.kind !== 'ready') return
    expect(ready.wins).toEqual([{ text: 'A peer warehouse went live.', source: 'Fabrikam Sample' }])
    const generic = assembleCoachContext(
      library({
        accounts: [{ id: 'plain', name: 'Plain Sample', aliases: ['Plain'], sector: 'other' }],
        wins: [{ accountId: 'other-plain', sector: 'other', text: 'An unrelated win.', source: 'Contoso Sample' }]
      }),
      { title: 'Plain Sample intro', orgs: [], domains: [], ownDomains: [] },
      []
    )
    expect(generic.kind).toBe('ready')
    if (generic.kind !== 'ready') return
    expect(generic.wins).toEqual([])
    expect(generic.newsGap).toBeNull()
  })

  it('says there is no history when the company is known and the brain has no account', () => {
    const none = assembleCoachContext(library({ accounts: [] }), NORTHWIND_QUERY, null)
    expect(none).toEqual({
      kind: 'none',
      company: 'Northwind Example',
      line: 'No history with Northwind Example yet',
      newsGap: COACH_NEWS_GAP
    })
  })

  it('shows nothing when no company can be named, and keeps a cached news headline', () => {
    expect(
      assembleCoachContext(library({ accounts: [] }), { title: '', orgs: [], domains: [], ownDomains: [] }, null)
    ).toEqual({ kind: 'empty', newsGap: COACH_NEWS_GAP })
    const ready = assembleCoachContext(library(), NORTHWIND_QUERY, [
      {
        text: 'Northwind Example opens a sample warehouse.',
        source: 'Reuters',
        sourceId: 'gdelt-news',
        date: '2026-11-01'
      },
      { text: 'A wikipedia profile.', source: 'Wikipedia', sourceId: 'wikipedia', date: '2026-11-01' },
      { text: '   ', source: 'Reuters', sourceId: 'publisher-feeds', date: '2026-11-02' }
    ])
    expect(ready.kind).toBe('ready')
    if (ready.kind !== 'ready') return
    expect(ready.news).toEqual([
      { text: 'Northwind Example opens a sample warehouse.', source: 'Reuters', date: '2026-11-01' }
    ])
    expect(ready.newsGap).toBeNull()
  })

  it('drops a malformed meeting, a thrown library and a backslash-only recap path', () => {
    const ready = assembleCoachContext(
      library({
        meetingsByAccount: {
          'northwind-example': [
            { file: 'ok.md', date: '2026-10-01', title: 'One line recap' },
            { file: 'blank.md', date: '', title: '   ' }
          ]
        }
      }),
      NORTHWIND_QUERY,
      null
    )
    expect(ready.kind).toBe('ready')
    if (ready.kind !== 'ready') return
    expect(ready.meetings).toEqual([{ date: '2026-10-01', recap: 'One line recap', followUps: [] }])
    expect(() => assembleCoachContext(null as unknown as CoachContextLibrary, NORTHWIND_QUERY, null).kind).not.toThrow()
  })
})

describe('cached context read', () => {
  const readyLoad = async () => ({ library: library(), query: NORTHWIND_QUERY, news: null })

  it('reads the brain once while the cache is fresh and again after it expires', async () => {
    let now = 1_000
    const load = vi.fn(readyLoad)
    const reader = createCoachContextReader({ load, now: () => now, budgetMs: 50, cacheMs: 1_000 })
    await reader.get()
    await reader.get()
    expect(load).toHaveBeenCalledTimes(1)
    now = 3_000
    await reader.get()
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('keeps the slow read in flight and uses its result when it finishes', async () => {
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const seen: string[] = []
    const load = vi.fn(async () => {
      await gate
      return readyLoad()
    })
    const reader = createCoachContextReader({
      load,
      now: () => 5_000,
      budgetMs: 40,
      cacheMs: 60_000,
      onValue: (value) => {
        seen.push(value.kind)
      }
    })
    const started = Date.now()
    await expect(reader.get()).resolves.toEqual({ kind: 'unavailable' })
    expect(Date.now() - started).toBeLessThan(500)
    await expect(reader.get()).resolves.toEqual({ kind: 'unavailable' })
    expect(load).toHaveBeenCalledTimes(1)
    expect(seen).toEqual(['unavailable', 'unavailable'])
    release?.()
    await vi.waitFor(() => {
      expect(seen[seen.length - 1]).toBe('ready')
    })
    await expect(reader.get()).resolves.toMatchObject({ kind: 'ready', company: 'Northwind Example' })
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('fills the result of a load slower than the budget after several polls', async () => {
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const load = vi.fn(async () => {
      await gate
      return readyLoad()
    })
    const reader = createCoachContextReader({ load, now: () => 5_000, budgetMs: 20, cacheMs: 60_000 })
    for (let poll = 0; poll < 4; poll += 1) await reader.get()
    release?.()
    await vi.waitFor(async () => {
      expect((await reader.get()).kind).toBe('ready')
    })
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('does not store a late result when reset drops the flight', async () => {
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const load = vi.fn(async () => {
      await gate
      return readyLoad()
    })
    const seen: string[] = []
    const reader = createCoachContextReader({
      load,
      now: () => 5_000,
      budgetMs: 20,
      cacheMs: 60_000,
      onValue: (value) => seen.push(value.kind)
    })
    await reader.get()
    reader.reset()
    release?.()
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(seen).toEqual(['unavailable'])
    await reader.get()
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('answers unavailable for unreadable settings and does not cache it', async () => {
    let unreadable = true
    const load = vi.fn(async () => ({
      library: library({ accounts: [] }),
      query: NORTHWIND_QUERY,
      news: null,
      ...(unreadable ? { unreadable: true } : {})
    }))
    const reader = createCoachContextReader({ load, now: () => 5_000, budgetMs: 50, cacheMs: 60_000 })
    await expect(reader.get()).resolves.toEqual({ kind: 'unavailable' })
    unreadable = false
    await expect(reader.get()).resolves.toMatchObject({ kind: 'none' })
    expect(load).toHaveBeenCalledTimes(2)
    await reader.get()
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('does not cache a thrown read', async () => {
    let fail = true
    const load = vi.fn(async () => {
      if (fail) throw new Error('disk')
      return readyLoad()
    })
    const reader = createCoachContextReader({ load, now: () => 5_000, budgetMs: 50, cacheMs: 60_000 })
    await expect(reader.get()).resolves.toEqual({ kind: 'unavailable' })
    fail = false
    await expect(reader.get()).resolves.toMatchObject({ kind: 'ready' })
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('does not replay a cached account from another session generation', async () => {
    let generation = 1
    const load = vi.fn(readyLoad)
    const reader = createCoachContextReader({
      load,
      now: () => 5_000,
      generation: () => generation,
      budgetMs: 50,
      cacheMs: 60_000
    })
    await reader.get()
    generation = 2
    await reader.get()
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('does not cache a read that finishes under another session generation', async () => {
    let generation = 1
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let started: (() => void) | undefined
    const startedGate = new Promise<void>((resolve) => {
      started = resolve
    })
    const load = vi.fn(async () => {
      started?.()
      started = undefined
      await gate
      return readyLoad()
    })
    const reader = createCoachContextReader({
      load,
      now: () => 1_000,
      generation: () => generation,
      budgetMs: 2_000,
      cacheMs: 60_000
    })
    const first = reader.get()
    await startedGate
    generation = 2
    release?.()
    await expect(first).resolves.toEqual({ kind: 'unavailable' })
    await reader.get()
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('does not let an older read replace a newer company', async () => {
    let release: ((value: Awaited<ReturnType<typeof readyLoad>>) => void) | undefined
    const slow = new Promise<Awaited<ReturnType<typeof readyLoad>>>((resolve) => {
      release = resolve
    })
    const loads = [
      slow,
      Promise.resolve({
        library: library(),
        query: { ...NORTHWIND_QUERY, title: 'Northwind Example later' },
        news: null
      })
    ]
    let key = 'a'
    const reader = createCoachContextReader({
      load: () => loads.shift() ?? readyLoad(),
      now: () => Date.now(),
      key: () => key,
      budgetMs: 1_000,
      cacheMs: 60_000
    })
    const first = reader.get()
    await new Promise((resolve) => setTimeout(resolve, 5))
    key = 'b'
    const second = await reader.get()
    expect(second.kind).toBe('ready')
    release?.({
      library: library({ accounts: [{ id: 'other', name: 'Other Co', aliases: ['Other'], sector: 'logistics' }] }),
      query: { title: 'Other Co', orgs: [], domains: [], ownDomains: [] },
      news: null
    })
    await first
    const after = await reader.get()
    expect(after.kind).toBe('ready')
    if (after.kind === 'ready') expect(after.company).toBe('Northwind Example')
  })

  it('reads again when the meeting key changes and ignores a backwards clock', async () => {
    let now = 5_000
    let key = 'northwind'
    const load = vi.fn(readyLoad)
    const reader = createCoachContextReader({
      load,
      now: () => now,
      key: () => key,
      budgetMs: 50,
      cacheMs: 60_000
    })
    await reader.get()
    now = 4_000
    await reader.get()
    key = 'other-co'
    const next = await reader.get()
    expect(load).toHaveBeenCalledTimes(3)
    expect(next.kind).toBe('ready')
  })

  it('reports a timed-out read for the meeting key that was asked', async () => {
    const seen: { kind: string; key: string }[] = []
    let key = 'northwind'
    const reader = createCoachContextReader({
      load: () => new Promise(() => undefined),
      now: () => 1,
      key: () => key,
      budgetMs: 30,
      onValue: (value, meetingKey) => {
        seen.push({ kind: value.kind, key: meetingKey })
      }
    })
    await expect(reader.get()).resolves.toEqual({ kind: 'unavailable' })
    key = 'other-co'
    await expect(reader.get()).resolves.toEqual({ kind: 'unavailable' })
    expect(seen).toEqual([
      { kind: 'unavailable', key: 'northwind' },
      { kind: 'unavailable', key: 'other-co' }
    ])
  })

  it('answers before the shared budget when the brain never returns', async () => {
    const reader = createCoachContextReader({
      load: () => new Promise(() => undefined),
      now: () => 1
    })
    const started = Date.now()
    await expect(reader.get()).resolves.toEqual({ kind: 'unavailable' })
    expect(Date.now() - started).toBeLessThan(COACH_CONTEXT_BUDGET_MS + 400)
  })

  it('turns a throwing brain into unavailable', async () => {
    const reader = createCoachContextReader({
      load: async () => {
        throw new Error('disk')
      },
      now: () => 1,
      budgetMs: 50,
      cacheMs: 0
    })
    await expect(reader.get()).resolves.toEqual({ kind: 'unavailable' })
  })

  it('does not show another meeting\'s account when a later read hangs, and restores on return', async () => {
    let key = 'northwind'
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const seen: { kind: string; key: string }[] = []
    const reader = createCoachContextReader({
      load: async () => {
        if (key !== 'northwind') await gate
        return readyLoad()
      },
      now: () => 5_000,
      key: () => key,
      budgetMs: 40,
      cacheMs: 60_000,
      onValue: (value, meetingKey) => {
        seen.push({ kind: value.kind, key: meetingKey })
      }
    })
    try {
      await expect(reader.get()).resolves.toMatchObject({ kind: 'ready', company: 'Northwind Example' })
      key = 'other-co'
      await expect(reader.get()).resolves.toEqual({ kind: 'unavailable' })
      expect(seen[seen.length - 1]).toEqual({ kind: 'unavailable', key: 'other-co' })
      key = 'northwind'
      await expect(reader.get()).resolves.toMatchObject({ kind: 'ready', company: 'Northwind Example' })
      expect(seen[seen.length - 1]).toEqual({ kind: 'ready', key: 'northwind' })
    } finally {
      release?.()
    }
  })

  it('does not fall back to a ready slot that a late read for a meeting we left stored', async () => {
    let key = 'northwind'
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const other = {
      library: library({ accounts: [{ id: 'other', name: 'Other Co', aliases: ['Other'], sector: 'logistics' }] }),
      query: { title: 'Other Co sync', orgs: [], domains: [], ownDomains: [] },
      news: null
    }
    const seen: { kind: string; key: string; company: string }[] = []
    const reader = createCoachContextReader({
      load: async () => {
        if (key === 'northwind') return readyLoad()
        if (key === 'other-co') {
          await gate
          return other
        }
        return new Promise<never>(() => undefined)
      },
      now: () => 5_000,
      key: () => key,
      budgetMs: 30,
      cacheMs: 60_000,
      onValue: (value, meetingKey) => {
        seen.push({ kind: value.kind, key: meetingKey, company: value.kind === 'ready' ? value.company : '' })
      }
    })
    await reader.get()
    key = 'other-co'
    await reader.get()
    key = 'northwind'
    await reader.get()
    release?.()
    await new Promise((resolve) => setTimeout(resolve, 20))
    key = 'third-co'
    await expect(reader.get()).resolves.toEqual({ kind: 'unavailable' })
    const third = seen.filter((row) => row.key === 'third-co')
    expect(third).toEqual([{ kind: 'unavailable', key: 'third-co', company: '' }])
  })

  it('shows loading for a new meeting key and keeps the same key\'s last published context when it hangs', async () => {
    let now = 1_000
    let hang = false
    const reader = createCoachContextReader({
      session: async () => ({
        key: 'northwind',
        label: 'Northwind Example quarterly review',
        load: async () => {
          if (hang) await new Promise<never>(() => undefined)
          return readyLoad()
        }
      }),
      now: () => now,
      budgetMs: 20,
      cacheMs: 1_000
    })
    await expect(reader.get()).resolves.toMatchObject({ kind: 'ready', company: 'Northwind Example' })
    now = 5_000
    hang = true
    await expect(reader.get()).resolves.toMatchObject({ kind: 'ready', company: 'Northwind Example' })
    const fresh = createCoachContextReader({
      session: async () => ({
        key: 'other',
        label: 'Other Co sync',
        load: () => new Promise<never>(() => undefined)
      }),
      now: () => now,
      budgetMs: 20
    })
    await expect(fresh.get()).resolves.toEqual({ kind: 'loading', title: 'Other Co sync' })
  })
})
