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
    expect(hit!.memory.summary).toContain('A320neo')
    expect(hit!.highlights.length).toBeGreaterThanOrEqual(2)
    // Strictly GET requests only (never POSTs a new conversation / burns tokens)
    expect(fetchFn.mock.calls.every(([, init]) => (init as RequestInit)?.method === 'GET')).toBe(true)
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
})
