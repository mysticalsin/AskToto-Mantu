import { describe, expect, it, vi } from 'vitest'
import { COACH_SOURCES_IPC } from '@shared/live-coach/sources'
import type { AuthorizeSender } from '../ipc/sender-auth'
import { bootstrapLiveCoach } from './live-coach-wiring'

vi.mock('../secrets', () => ({ encryptSecret: (plain: string) => Buffer.from(plain), decryptSecret: String }))
vi.mock('./live-coach-brief-wiring', () => ({
  seedBrainIntoProfile: vi.fn(),
  createProductionBrief: vi.fn(() => ({
    service: {
      get: async () => ({ kind: 'empty' }),
      refresh: async () => ({ kind: 'empty' }),
      inProgress: async () => false
    },
    stop: () => undefined
  }))
}))

const START = 1_700_000_000_000
const REG_ID = `cmcp-${'c'.repeat(24)}`
const registration = {
  id: REG_ID,
  label: 'Spotlight Ref',
  state: 'enabled',
  tools: [
    {
      name: 'search',
      description: '',
      effect: 'read',
      inputDigest: 'd',
      required: ['query'],
      properties: ['query'],
      closed: true
    }
  ],
  allowedTools: ['search']
}

const own = {
  id: 'c-aabbccddeeff0011',
  kind: 'custom',
  label: 'Notes',
  endpointUrl: '',
  connected: true,
  tools: ['search'],
  extraHeaders: {}
}

function boot(o: { sources?: Record<string, boolean>; withMcp?: boolean; rule?: string }) {
  const handlers = new Map<string, (event: unknown, raw?: unknown) => Promise<unknown>>()
  const callTool = vi.fn(async () => ({
    ok: true as const,
    effect: 'read' as const,
    output: { content: [{ type: 'text', text: '[{"title":"Acme rollout","why":"same sector"}]' }] }
  }))
  bootstrapLiveCoach({
    brief: {
      get: async () => ({ kind: 'empty' }),
      refresh: async () => ({ kind: 'empty' }),
      inProgress: async () => false
    },
    ipcMain: { handle: vi.fn((channel: string, fn: never) => void handlers.set(channel, fn)) },
    authorizeSender: (() => null) as unknown as AuthorizeSender,
    requireAuth: () => true,
    providerDeps: () =>
      ({
        getSettings: () => ({
          liveCoach: true,
          liveCoachSources: o.sources ?? {},
          redactSensitive: true,
          mcpConnections: [own],
          cliConnected: {}
        }),
        redactSecrets: (t: string) => t
      }) as never,
    coachingAllowed: () => true,
    coachingOff: () => false,
    host: {
      app: { getPath: () => 'synthetic-user-data', isPackaged: false },
      ownerSession: { currentOwnerKey: () => null, currentTenantKey: () => null }
    },
    consent: { get: async () => 'accepted', set: async () => true },
    env: { METIS_COACH_HARNESS: '1' },
    ...(o.withMcp === false
      ? {}
      : {
          customMcp: {
            registry: { list: async () => [registration as never] },
            service: { callTool } as never,
            ownServersRule: async () => o.rule ?? null
          }
        })
  })
  const ev = { sender: { id: 1 } }
  return {
    callTool,
    handlers,
    list: () => handlers.get(COACH_SOURCES_IPC.list)!(ev),
    query: () =>
      handlers.get(COACH_SOURCES_IPC.query)!(ev, { meetingStartedAt: START, company: 'Globex', topics: ['invoices'] })
  }
}

describe('live coach sources wiring', () => {
  it('registers no sources channel without the custom connections', () => {
    expect([...boot({ withMcp: false }).handlers.keys()]).not.toContain(COACH_SOURCES_IPC.list)
  })
  it('is off by default: nothing is asked of any connection until the person allows it', async () => {
    const h = boot({})
    expect(await h.query()).toEqual({ tips: [] })
    expect(h.callTool).not.toHaveBeenCalled()
    const list = (await h.list()) as { sources: Array<{ id: string; allowed: boolean }> }
    expect(list.sources.find((s) => s.id === 'spotlight-ref')?.allowed).toBe(false)
  })
  it("hears the company's rule against a person's own servers", async () => {
    const ids = async (rule?: string): Promise<string[]> =>
      ((await boot({ rule }).list()) as { sources: Array<{ id: string }> }).sources.map((s) => s.id)
    expect(await ids()).toContain(own.id)
    expect(await ids('customMcp.allow')).not.toContain(own.id)
  })
  it('reads the connection the person switched on, through the real module', async () => {
    const h = boot({ sources: { 'spotlight-ref': true } })
    expect(await h.query()).toEqual({
      tips: [{ kind: 'reference', sourceId: 'spotlight-ref', title: 'Acme rollout', why: 'same sector' }]
    })
    expect(h.callTool).toHaveBeenCalledTimes(1)
  })
})
