import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BRAIN_BUDGET_MS,
  brainLookupFrom,
  clearCoachGroundingCache,
  coachGroundingQuery,
  gatherCoachGrounding,
  type BrainLookup,
  type GroundingDeps
} from './coach-brain-context'

const hit = (text: string, source = 'Acme Kickoff', date: string | null = '10 Nov') => ({ text, source, date })

function deps(over: Partial<GroundingDeps> = {}): GroundingDeps {
  return {
    brainSearch: async () => ({ ok: true, hits: [hit('Renewal is in May.')] }),
    intelHeld: () => ({
      company: 'Acme',
      bullets: [{ text: 'Acme opened a plant.', sourceName: 'Reuters', date: '2026-11-12' }]
    }),
    now: () => 0,
    redact: (text) => text.replace(/sk-[a-z0-9]+/g, '[redacted]'),
    ...over
  }
}

const lines = [
  { speaker: 'you', text: 'my private aside stays local' },
  { speaker: 'them', text: 'What is the renewal date?' },
  { speaker: 'you', text: 'let me think' },
  { speaker: 'them', text: 'And the support fee?' }
]

describe('gatherCoachGrounding', () => {
  beforeEach(() => {
    clearCoachGroundingCache()
  })

  it('uses a 350ms brain budget', () => {
    expect(BRAIN_BUDGET_MS).toBe(350)
  })

  it('returns at most four brain facts and four intel facts with authoritative refs', async () => {
    const brain = Array.from({ length: 6 }, (_, i) => hit(`Brain fact ${i} `.repeat(20), `Meeting ${i}`, '1 Jan'))
    const bullets = Array.from({ length: 6 }, (_, i) => ({
      text: `Intel fact ${i} `.repeat(12),
      sourceName: `Desk ${i}`,
      date: '2026-11-01'
    }))
    const facts = await gatherCoachGrounding(
      { lines, redactSensitive: false },
      deps({
        brainSearch: async () => ({ ok: true, hits: brain }),
        intelHeld: () => ({ company: 'Acme', bullets })
      })
    )
    const brainFacts = facts.filter((f) => f.kind === 'brain')
    const intelFacts = facts.filter((f) => f.kind === 'intel')
    expect(brainFacts.length).toBeLessThanOrEqual(4)
    expect(intelFacts.length).toBeLessThanOrEqual(4)
    expect(brainFacts.reduce((n, f) => n + f.text.length, 0)).toBeLessThanOrEqual(800)
    expect(intelFacts.reduce((n, f) => n + f.text.length, 0)).toBeLessThanOrEqual(600)
    expect(brainFacts.map((f) => f.ref)).toEqual(['B1', 'B2', 'B3', 'B4'].slice(0, brainFacts.length))
    expect(intelFacts.map((f) => f.ref)).toEqual(['I1', 'I2', 'I3', 'I4'].slice(0, intelFacts.length))
    expect(intelFacts[0]).toMatchObject({ source: 'Desk 0', date: '1 Nov', kind: 'intel' })
    expect(facts.length).toBeGreaterThan(0)
  })

  it('returns no brain facts when the lookup is slower than 350ms, unverified, or throws', async () => {
    const slow = gatherCoachGrounding(
      { lines, redactSensitive: false },
      deps({ brainSearch: () => new Promise<BrainLookup>(() => {}) })
    )
    const started = Date.now()
    await expect(slow).resolves.toEqual([expect.objectContaining({ ref: 'I1', kind: 'intel' })])
    expect(Date.now() - started).toBeLessThan(BRAIN_BUDGET_MS + 80)

    const unverified = await gatherCoachGrounding(
      { lines, redactSensitive: false },
      deps({ brainSearch: async () => ({ ok: false, reason: 'unverified' }) })
    )
    expect(unverified.filter((f) => f.kind === 'brain')).toEqual([])

    const failed = await gatherCoachGrounding(
      { lines, redactSensitive: false },
      deps({
        brainSearch: async () => {
          throw new Error('disk')
        }
      })
    )
    expect(failed.filter((f) => f.kind === 'brain')).toEqual([])
  })

  it('redacts brain facts only, prefers their lines, and caps the query at 240 characters', async () => {
    const seen: string[] = []
    const facts = await gatherCoachGrounding(
      {
        lines: [
          { speaker: 'you', text: 'sk-secret aside that should not be the query' },
          { speaker: 'them', text: 'x'.repeat(300) }
        ],
        redactSensitive: true
      },
      deps({
        brainSearch: async (query) => {
          seen.push(query)
          return { ok: true, hits: [hit('token sk-abcdef in the note')] }
        }
      })
    )
    expect(seen[0]?.length).toBeLessThanOrEqual(240)
    expect(seen[0]).not.toContain('sk-secret')
    expect(seen[0]?.startsWith('Acme')).toBe(true)
    expect(facts.find((f) => f.kind === 'brain')?.text).toContain('[redacted]')
    expect(facts.find((f) => f.kind === 'brain')?.text).not.toContain('sk-abcdef')
    expect(facts.find((f) => f.kind === 'intel')?.text).toBe('Acme opened a plant.')
  })

  it('asks with an empty company and returns nothing when both sides are empty', async () => {
    const search = vi.fn(async () => ({ ok: true, hits: [] }) satisfies BrainLookup)
    const facts = await gatherCoachGrounding(
      { lines: [], redactSensitive: false },
      deps({ brainSearch: search, intelHeld: () => null })
    )
    expect(facts).toEqual([])
    expect(search).toHaveBeenCalledWith('')
    expect(coachGroundingQuery([{ speaker: 'you', text: 'only me' }], null)).toBe('only me')
  })

  it('keeps intel when brain throws before returning a promise, and shortens an ISO date', async () => {
    const thrown = await gatherCoachGrounding(
      { lines, redactSensitive: false },
      deps({
        brainSearch: () => {
          throw new Error('sync')
        }
      })
    )
    expect(thrown.filter((f) => f.kind === 'brain')).toEqual([])
    expect(thrown.some((f) => f.kind === 'intel')).toBe(true)
    const dated = await gatherCoachGrounding(
      { lines, redactSensitive: false },
      deps({
        brainSearch: async () => ({ ok: true, hits: [hit('Renewal is in May.', 'Acme Kickoff', '2026-11-10')] })
      })
    )
    expect(dated.find((f) => f.kind === 'brain')).toMatchObject({ source: 'Acme Kickoff', date: '10 Nov' })
  })

  it('clamps source to 80 characters and date to 40', async () => {
    const facts = await gatherCoachGrounding(
      { lines, redactSensitive: false },
      deps({
        brainSearch: async () => ({
          ok: true,
          hits: [hit('Renewal is in May.', 'S'.repeat(90), 'D'.repeat(50))]
        }),
        intelHeld: () => ({
          company: 'Acme',
          bullets: [{ text: 'Acme opened a plant.', sourceName: 'N'.repeat(90), date: '2026-11-12' }]
        })
      })
    )
    const brain = facts.find((f) => f.kind === 'brain')
    const intel = facts.find((f) => f.kind === 'intel')
    expect(brain?.source).toBe('S'.repeat(80))
    expect(brain?.date).toBe('D'.repeat(40))
    expect(intel?.source).toBe('N'.repeat(80))
    expect(intel?.date).toBe('12 Nov')
  })

  it('scopes brain search with companyHint when intelHeld is null', async () => {
    const search = vi.fn(
      async (_query: string) => ({ ok: true, hits: [hit('Budget approved for Q2.')] }) satisfies BrainLookup
    )
    const facts = await gatherCoachGrounding(
      { lines, redactSensitive: false, companyHint: 'Acme Robotics' },
      deps({ brainSearch: search, intelHeld: () => null })
    )
    expect(search).toHaveBeenCalledTimes(1)
    expect(search.mock.calls[0]?.[0]).toMatch(/^Acme Robotics What is the renewal date\?/)
    expect(facts).toEqual([expect.objectContaining({ ref: 'B1', kind: 'brain', text: 'Budget approved for Q2.' })])
  })

  it('caches brain lookups for 15s by normalized query and redactSensitive, evicting past 16 entries', async () => {
    let clock = 10_000
    const search = vi.fn(async (q: string) => ({ ok: true, hits: [hit(`Fact for ${q}`)] }) satisfies BrainLookup)
    const d = deps({ brainSearch: search, intelHeld: () => null, now: () => clock })

    // First call hits brainSearch
    await gatherCoachGrounding(
      { lines: [{ speaker: 'them', text: 'What is the renewal date?' }], redactSensitive: false },
      d
    )
    expect(search).toHaveBeenCalledTimes(1)

    // Equivalent normalized query within 15s reuses cache
    clock = 24_999
    const cached = await gatherCoachGrounding(
      { lines: [{ speaker: 'them', text: '  what  is the RENEWAL date?  ' }], redactSensitive: false },
      d
    )
    expect(search).toHaveBeenCalledTimes(1)
    expect(cached[0]?.text).toBe('Fact for What is the renewal date?')

    // Different redactSensitive misses cache
    await gatherCoachGrounding(
      { lines: [{ speaker: 'them', text: 'What is the renewal date?' }], redactSensitive: true },
      d
    )
    expect(search).toHaveBeenCalledTimes(2)

    // At 15s TTL boundary, entry is stale and re-queries
    clock = 25_000
    await gatherCoachGrounding(
      { lines: [{ speaker: 'them', text: 'What is the renewal date?' }], redactSensitive: false },
      d
    )
    expect(search).toHaveBeenCalledTimes(3)

    // Bounded to 16 entries: filling 16 more distinct queries evicts the oldest
    clearCoachGroundingCache()
    search.mockClear()
    for (let i = 0; i < 17; i++) {
      await gatherCoachGrounding(
        { lines: [{ speaker: 'them', text: `Distinct topic number ${i}` }], redactSensitive: false },
        d
      )
    }
    expect(search).toHaveBeenCalledTimes(17)
    // Entry 0 was evicted; entry 16 is still cached
    await gatherCoachGrounding(
      { lines: [{ speaker: 'them', text: 'Distinct topic number 16' }], redactSensitive: false },
      d
    )
    expect(search).toHaveBeenCalledTimes(17)
    await gatherCoachGrounding(
      { lines: [{ speaker: 'them', text: 'Distinct topic number 0' }], redactSensitive: false },
      d
    )
    expect(search).toHaveBeenCalledTimes(18)
  })
})

describe('brainLookupFrom', () => {
  it('reads fenced lines for a verified owner and refuses any other recall status', () => {
    const block = 'historical record\n"""\nClaire owns the renewal.\nFee is 12%.\n"""'
    const ok = brainLookupFrom({
      block,
      matched: true,
      recallStatus: 'ok',
      sourceReferences: [
        { source: 'C:\\notes\\Acme Kickoff.md', date: '2026-11-10' },
        { source: '/notes/Fee Note.txt', date: '1 May' }
      ]
    })
    // No inline cite: the reference list is not a line index, so nothing is attributed.
    expect(ok).toEqual({ ok: true, hits: [] })
    expect(brainLookupFrom({ block, matched: false, recallStatus: 'signed-out', sourceReferences: [] })).toEqual({
      ok: false,
      reason: 'unverified'
    })
    const empty = brainLookupFrom({
      block: '',
      matched: false,
      recallStatus: 'partition-empty',
      sourceReferences: []
    })
    expect(empty).toEqual({
      ok: true,
      hits: []
    })
    expect(brainLookupFrom({ block, matched: true, recallStatus: 'locked', sourceReferences: [] }).ok).toBe(false)
  })

  it('uses the meeting named in the fact when the source list is for other lines', () => {
    const block = '"""\n- Claire, most recent "Acme Kickoff" (10 Nov).\n"""'
    const got = brainLookupFrom({
      block,
      matched: true,
      recallStatus: 'ok',
      sourceReferences: [
        { source: 'old-notes.md', date: '1 Jan' },
        { source: 'other.md', date: '2 Feb' }
      ]
    })
    expect(got).toEqual({
      ok: true,
      hits: [{ text: '- Claire, most recent "Acme Kickoff" (10 Nov).', source: 'Acme Kickoff', date: '10 Nov' }]
    })
  })

  it('does not cite an uncited line from another meeting in sourceReferences', () => {
    const block = '"""\nClaire owns the renewal.\nRisk: the fee changed [Q3 Review].\n"""'
    const got = brainLookupFrom({
      block,
      matched: true,
      recallStatus: 'ok',
      sourceReferences: [{ source: 'Other Meeting.md', date: '2 Feb' }]
    })
    expect(got).toEqual({
      ok: true,
      hits: [{ text: 'Risk: the fee changed [Q3 Review].', source: 'Q3 Review', date: null }]
    })
    if (got.ok) {
      expect(got.hits.some((item) => item.source === 'Other Meeting' || item.date === '2 Feb')).toBe(false)
    }
  })

  it('splits one line into a fact per sentence, each with its own cite', () => {
    const block = '"""\nFee is 12% [Fee Note, 1 May]. Risk: the date slipped [Q3 Review]. The owner is still open.\n"""'
    const got = brainLookupFrom({
      block,
      matched: true,
      recallStatus: 'ok',
      sourceReferences: [{ source: 'Wrong Meeting.md', date: '9 Sep' }]
    })
    expect(got).toEqual({
      ok: true,
      hits: [
        { text: 'Fee is 12% [Fee Note, 1 May].', source: 'Fee Note', date: '1 May' },
        { text: 'Risk: the date slipped [Q3 Review].', source: 'Q3 Review', date: null }
      ]
    })
  })

  it('uses the trailing meeting cite, not an earlier bracket on the same sentence', () => {
    const block =
      '"""\n- Claire (AE [role-file.md, 1 Jan]): seen in 2 meetings, most recent "Acme Kickoff" (10 Nov).\n"""'
    const got = brainLookupFrom({
      block,
      matched: true,
      recallStatus: 'ok',
      sourceReferences: [{ source: 'Other Meeting.md', date: '2 Feb' }]
    })
    expect(got).toEqual({
      ok: true,
      hits: [
        {
          text: '- Claire (AE [role-file.md, 1 Jan]): seen in 2 meetings, most recent "Acme Kickoff" (10 Nov).',
          source: 'Acme Kickoff',
          date: '10 Nov'
        }
      ]
    })
  })
})
