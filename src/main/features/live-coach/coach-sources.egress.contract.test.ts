/**
 * D-COACH-02 / MF-29: a coach connection is asked the company name and short topic tags only.
 * The counterpart line below is on the tick on purpose. It must not appear in any tool argument.
 */
import { describe, expect, it, vi } from 'vitest'
import { COACH_SOURCES_IPC } from '@shared/live-coach/sources'
import { registerLiveCoachIpc } from '../../ipc/live-coach-ipc'
import type { AuthorizeSender } from '../../ipc/sender-auth'
import { createCoachSources } from './coach-sources'

const START = 1_700_000_000_000
const CANARY = 'the zebra quartet ships on the ninth of fog'
const CANARY_WORD = /\b(zebra|quartet|ninth|fog)\b/i
const OUTGOING =
  /^[^;]{1,120}(; [^,;]{1,32}(, [^,;]{1,32}){0,2})?$|^[^;,]{1,32}(, [^,;]{1,32}){0,2}$/
const REG_ID = `cmcp-${'a'.repeat(24)}`
const PAIN = 'our onboarding approvals take far too long for every regional team'

const readReg = () => ({
  id: REG_ID,
  label: 'Spotlight Ref',
  state: 'enabled' as const,
  health: 'healthy' as const,
  tools: [
    {
      name: 'search_projects',
      description: 'x',
      effect: 'read' as const,
      inputDigest: 'd',
      required: ['query'],
      properties: ['query'],
      closed: true
    }
  ],
  allowedTools: ['search_projects']
})

function assertSafeQuery(query: string): void {
  expect(query).not.toMatch(CANARY_WORD)
  expect(query).toMatch(OUTGOING)
  const tags = query.includes('; ') ? query.slice(query.indexOf('; ') + 2).split(', ') : []
  for (const tag of tags) expect(tag.split(/\s+/).filter(Boolean).length).toBeLessThanOrEqual(3)
}

describe('coach MCP egress contract', () => {
  it('a renderer that sends a free query string reaches no connection', async () => {
    const callTool = vi.fn(async (_call: { args?: Record<string, unknown> }) => ({
      ok: true as const,
      effect: 'read' as const,
      output: { content: [{ type: 'text', text: '[{"title":"Acme rollout","why":"same sector"}]' }] }
    }))
    const sources = createCoachSources({
      registry: { list: async () => [readReg() as never] },
      service: { callTool } as never,
      settings: () => ({
        liveCoach: true,
        liveCoachSources: { 'spotlight-ref': true },
        redactSensitive: false,
        mcpConnections: []
      }),
      redact: (text) => text
    })
    const handlers = new Map<string, (event: unknown, raw?: unknown) => Promise<unknown>>()
    registerLiveCoachIpc({
      ipcMain: { handle: (channel: string, fn: never) => void handlers.set(channel, fn) },
      authorizeSender: (() => null) as unknown as AuthorizeSender,
      requireAuth: () => true,
      analyze: (async () => ({ kind: 'unavailable' })) as never,
      coachingAllowed: () => true,
      coachingOff: () => false,
      modelReady: () => false,
      consent: { get: async () => 'accepted', set: async () => true },
      brief: {
        get: async () => ({ kind: 'empty' }),
        refresh: async () => ({ kind: 'empty' }),
        inProgress: async () => false
      } as never,
      sources
    })
    const ask = (raw: unknown) => handlers.get(COACH_SOURCES_IPC.query)!({ sender: { id: 1 } }, raw)
    expect(await ask({ meetingStartedAt: START, query: CANARY })).toEqual({ tips: [] })
    expect(
      await ask({ meetingStartedAt: START, company: 'Northwind Example', topics: [PAIN] })
    ).toEqual({ tips: [] })
    expect(await ask({ meetingStartedAt: START, company: null, topics: [CANARY] })).toEqual({ tips: [] })
    expect(callTool).not.toHaveBeenCalled()
    const tips = await ask({
      meetingStartedAt: START,
      company: 'Northwind Example',
      topics: ['onboarding approvals']
    })
    expect(tips).toEqual({
      tips: [{ kind: 'reference', sourceId: 'spotlight-ref', title: 'Acme rollout', why: 'same sector' }]
    })
    expect(callTool).toHaveBeenCalledTimes(1)
    const sent = callTool.mock.calls[0]?.[0]?.args?.query
    assertSafeQuery(String(sent))
    expect(sent).toBe('Northwind Example; onboarding approvals')
  })
})
