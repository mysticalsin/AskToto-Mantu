import { describe, expect, it, vi } from 'vitest'
import { findExistingMantuCompassResearch } from './dust-compass-lookup'

describe('findExistingMantuCompassResearch (zero-token Dust reuse)', () => {
  it('skips immediately with zero network calls when Dust is not connected', async () => {
    const fetchFn = vi.fn()
    const hit = await findExistingMantuCompassResearch('Airbus', {
      workspaceId: '',
      apiKey: '',
      fetchFn: fetchFn as unknown as typeof fetch
    })
    expect(hit).toBeNull()
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('reuses an existing MantuCompass Dust conversation via GET only (zero LLM tokens)', async () => {
    const fetchFn = vi.fn(async (url: string, _init?: RequestInit) => {
      if (url.endsWith('/assistant/conversations')) {
        return {
          ok: true,
          json: async () => ({
            conversations: [
              { sId: 'c_other', title: 'Random HR note', created: 1733000000 },
              { sId: 'c_compass_airbus', title: 'MantuCompass - Airbus Q1 Account Brief', created: 1733400000 }
            ]
          })
        }
      }
      if (url.endsWith('/assistant/conversations/c_compass_airbus')) {
        return {
          ok: true,
          json: async () => ({
            conversation: {
              title: 'MantuCompass - Airbus Q1 Account Brief',
              created: 1733400000,
              content: [
                [{ type: 'user_message', content: '@MantuCompass research Airbus' }],
                [
                  {
                    type: 'agent_message',
                    configuration: { name: 'MantuCompass', sId: 'mantu-compass' },
                    content:
                      '## Airbus Account Research\n' +
                      '- Airbus is ramping A320neo monthly output toward 75 aircraft with strong engineering hiring in Toulouse.\n' +
                      '- Key entry point: embedded avionics verification and predictive maintenance AI pods.'
                  }
                ]
              ]
            }
          })
        }
      }
      return { ok: false, json: async () => null }
    })

    const hit = await findExistingMantuCompassResearch('Airbus', {
      workspaceId: 'ws_mantu',
      apiKey: 'sk_dust_test',
      fetchFn: fetchFn as unknown as typeof fetch
    })

    expect(hit).not.toBeNull()
    expect(hit!.memory.title).toContain('MantuCompass (Dust):')
    expect(hit!.memory.source).toBe('research')
    expect(hit!.memory.source).toBe('research')
    expect(hit!.memory.summary).toContain('A320neo')
    expect(hit!.highlights.length).toBeGreaterThanOrEqual(2)
    // Strictly GET requests only (never POSTs a new conversation / burns tokens)
    expect(fetchFn.mock.calls.every(([, init]) => (init as RequestInit)?.method === 'GET')).toBe(true)
  })

  it('names the day of the research as it was for the person', async () => {
    const zone = process.env.TZ
    process.env.TZ = 'America/Toronto'
    try {
      // Nine in the evening of 5 December in Toronto.
      const thread = {
        sId: 'c_1',
        title: 'MantuCompass - Airbus brief',
        created: Date.parse('2024-12-06T02:00:00Z') / 1000
      }
      const reply = {
        type: 'agent_message',
        configuration: { name: 'MantuCompass', sId: 'mantu-compass' },
        content: '- Airbus is ramping A320neo monthly output toward 75 aircraft with strong hiring in Toulouse.'
      }
      const fetchFn = vi.fn(async (url: string) => ({
        ok: true,
        json: async () =>
          url.endsWith('/c_1') ? { conversation: { ...thread, content: [[reply]] } } : { conversations: [thread] }
      }))
      const deps = { workspaceId: 'ws_mantu', apiKey: 'sk_dust_test', fetchFn: fetchFn as unknown as typeof fetch }
      expect((await findExistingMantuCompassResearch('Airbus', deps))?.memory.date).toBe('2024-12-05')
    } finally {
      if (zone === undefined) delete process.env.TZ
      else process.env.TZ = zone
    }
  })

  it('returns null gracefully when no MantuCompass thread exists for the company', async () => {
    const fetchFn = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        conversations: [{ sId: 'c_1', title: 'LVMH Weekly Sync', created: 1733000000 }]
      })
    }))
    const hit = await findExistingMantuCompassResearch('Airbus', {
      workspaceId: 'ws_mantu',
      apiKey: 'sk_dust_test',
      fetchFn: fetchFn as unknown as typeof fetch
    })
    expect(hit).toBeNull()
  })

  it('matches accented and punctuation company names with Unicode word boundaries and rejects partial words', async () => {
    const makeFetch = (title: string) =>
      vi.fn(async (url: string) => {
        if (url.endsWith('/assistant/conversations')) {
          return { ok: true, json: async () => ({ conversations: [{ sId: 'c_uni', title, created: 1733400000 }] }) }
        }
        return {
          ok: true,
          json: async () => ({
            conversation: {
              title,
              created: 1733400000,
              content: [
                [
                  {
                    type: 'agent_message',
                    configuration: { name: 'MantuCompass' },
                    content: '- Verified enterprise transformation notes for the European leadership team.'
                  }
                ]
              ]
            }
          })
        }
      })

    for (const [company, matchingTitle, nonMatchingTitle] of [
      ['Nestlé', 'MantuCompass: Nestlé Digital Supply Chain', 'MantuCompass: NestléWaters Briefing'],
      ['Société', 'MantuCompass - Société Générale Review', 'MantuCompass - SociétéX Review'],
      [
        'Électricité de France',
        'MantuCompass: Électricité de France Nuclear Grid',
        'MantuCompass: Électricité de FranceCorp'
      ],
      ['C++', 'MantuCompass: C++ Compiler Migration', 'MantuCompass: C++20 Standards']
    ] as const) {
      const okHit = await findExistingMantuCompassResearch(company, {
        workspaceId: 'ws_mantu',
        apiKey: 'sk_dust_test',
        fetchImpl: makeFetch(matchingTitle) as unknown as typeof fetch
      })
      expect(okHit, `${company} should match "${matchingTitle}"`).not.toBeNull()

      const badHit = await findExistingMantuCompassResearch(company, {
        workspaceId: 'ws_mantu',
        apiKey: 'sk_dust_test',
        fetchImpl: makeFetch(nonMatchingTitle) as unknown as typeof fetch
      })
      expect(badHit, `${company} must not match "${nonMatchingTitle}"`).toBeNull()
    }
  })

  it('fetches up to 3 candidate conversation details concurrently and selects the highest-priority valid match', async () => {
    const detailResolvers: Record<string, (value: unknown) => void> = {}
    const fetchedDetails: string[] = []
    const fetchImpl = vi.fn((url: string) => {
      if (url.endsWith('/assistant/conversations')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            conversations: [
              { sId: 'c_prio1', title: 'MantuCompass: Airbus Q4', created: 1733400000 },
              { sId: 'c_prio2', title: 'Airbus Engineering Notes', created: 1733300000 },
              { sId: 'c_prio3', title: 'Airbus Supply Chain', created: 1733200000 }
            ]
          })
        })
      }
      const id = url.split('/').pop()!
      fetchedDetails.push(id)
      return new Promise((resolve) => {
        detailResolvers[id] = resolve
      })
    })

    const lookup = findExistingMantuCompassResearch('Airbus', {
      workspaceId: 'ws_mantu',
      apiKey: 'sk_dust_test',
      fetchImpl: fetchImpl as unknown as typeof fetch
    })

    // Wait a tick for the list call to finish and fan out detail requests concurrently.
    await vi.waitFor(() => expect(fetchedDetails).toHaveLength(3))
    expect(fetchedDetails).toEqual(['c_prio1', 'c_prio2', 'c_prio3'])

    // Resolve lower-priority candidate first, then higher-priority candidate.
    detailResolvers.c_prio3({
      ok: true,
      json: async () => ({
        conversation: {
          title: 'Airbus Supply Chain',
          content: [
            [
              {
                type: 'agent_message',
                configuration: { name: 'MantuCompass' },
                content: '- Third priority supply chain note with enough length to qualify.'
              }
            ]
          ]
        }
      })
    })
    detailResolvers.c_prio2({ ok: false, json: async () => null })
    detailResolvers.c_prio1({
      ok: true,
      json: async () => ({
        conversation: {
          title: 'MantuCompass: Airbus Q4',
          content: [
            [
              {
                type: 'agent_message',
                configuration: { name: 'MantuCompass' },
                content: '- First priority MantuCompass summary for Airbus Q4 executive prep.'
              }
            ]
          ]
        }
      })
    })

    const hit = await lookup
    expect(hit).not.toBeNull()
    expect(hit!.memory.summary).toContain('First priority MantuCompass summary')
  })
})
