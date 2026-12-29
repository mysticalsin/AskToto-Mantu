import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuthorizeSender } from '../ipc/sender-auth'
import { clearCoachGroundingCache } from '../features/live-coach/coach-brain-context'
import { createScreenRing, publishScreenRing } from '../features/screen-ocr/screen-ring'
import { bootstrapLiveCoach } from './live-coach-wiring'

/**
 * Screen terms only steer the on-device Brain lookup. A canary word on the screen reaches the local Brain query and
 * nothing else: not the facts handed to the coach model, not a custom connection, not company intel, not a log line.
 */
const CANARY = 'quixotrelandium'

vi.mock('../secrets', () => ({ encryptSecret: (plain: string) => Buffer.from(plain), decryptSecret: String }))
vi.mock('../features/live-coach/meeting-context-wiring', () => ({
  createProductionCoachContext: () => ({
    get: async () => ({ kind: 'unavailable' as const }),
    pin: () => undefined,
    link: async () => false,
    reset: () => undefined
  })
}))
vi.mock('./live-coach-brief-wiring', () => ({
  seedBrainIntoProfile: async () => true,
  createProductionBrief: () => ({
    service: {
      get: async () => ({ kind: 'unavailable' as const }),
      refresh: async () => ({ kind: 'unavailable' as const }),
      inProgress: async () => false
    },
    stop: () => undefined
  })
}))

const seen = vi.hoisted(() => ({
  brainQueries: [] as string[],
  grounding: null as null | {
    gather: (input: { lines: { speaker: string; text: string }[]; redactSensitive: boolean }) => Promise<unknown>
  },
  analyze: null as null | ((request: unknown, signal: AbortSignal) => Promise<unknown>)
}))

vi.mock('../brain/context', () => ({
  buildBrainContextWithSources: vi.fn(async (_settings: unknown, query: string) => {
    seen.brainQueries.push(query)
    return {
      block: 'Notes:\n"""\nGlobex renewal is due in March [globex-notes.md, 2026-10-01].\n"""',
      matched: true,
      recallStatus: 'ok',
      sourceReferences: []
    }
  })
}))
vi.mock('../features/live-coach/coach-call', () => ({
  coachModelReady: () => true,
  createCoachAnalyzeFn: (_deps: unknown, grounding: typeof seen.grounding) => {
    seen.grounding = grounding
    return async () => ({ kind: 'unavailable' as const })
  }
}))
vi.mock('../ipc/live-coach-ipc', () => ({
  registerLiveCoachIpc: (deps: { analyze: typeof seen.analyze }) => {
    seen.analyze = deps.analyze
  }
}))

const LINES = [
  { speaker: 'them', text: 'Globex renewal timing is the worry' },
  { speaker: 'you', text: 'Understood' }
]

function boot(
  opts: { liveCoach?: boolean; background?: boolean; coachingAllowed?: boolean; screenClock?: () => number } = {}
) {
  const intelFetch = vi.fn()
  const callTool = vi.fn(async () => ({ ok: true }))
  bootstrapLiveCoach({
    brief: {
      get: async () => ({ kind: 'empty' as const }),
      refresh: async () => ({ kind: 'empty' as const }),
      inProgress: async () => false
    },
    screenClock: opts.screenClock ?? (() => 0),
    intel: {
      sources: vi.fn(() => []),
      test: vi.fn(),
      cues: vi.fn(() => null),
      held: vi.fn(() => ({ company: 'Globex', bullets: [] })),
      prefetch: intelFetch,
      reset: vi.fn(),
      end: vi.fn()
    } as never,
    customMcp: {
      registry: { list: () => [] } as never,
      service: { callTool } as never,
      ownServersRule: async () => null
    },
    ipcMain: { handle: vi.fn() },
    authorizeSender: (() => null) as unknown as AuthorizeSender,
    requireAuth: () => true,
    providerDeps: () =>
      ({
        getSettings: () => ({
          liveCoach: opts.liveCoach ?? true,
          backgroundScreenContext: opts.background ?? true,
          redactSensitive: false
        }),
        redactSecrets: (text: string) => text
      }) as never,
    coachingAllowed: () => opts.coachingAllowed ?? true,
    coachingOff: () => false,
    host: {
      app: { getPath: () => 'synthetic-user-data', isPackaged: true },
      ownerSession: { currentOwnerKey: () => null, currentTenantKey: () => null }
    },
    consent: { get: async () => 'accepted', set: async () => true },
    env: {}
  })
  return { intelFetch, callTool }
}

async function runCheck(): Promise<unknown> {
  await seen.analyze?.({ meetingStartedAt: 1, lines: LINES }, new AbortController().signal)
  if (!seen.grounding) throw new Error('no grounding slot')
  return seen.grounding.gather({ lines: LINES, redactSensitive: false })
}

describe('screen terms stay on the device', () => {
  const logged: string[] = []
  let spies: ReturnType<typeof vi.spyOn>[] = []

  beforeEach(() => {
    clearCoachGroundingCache()
    seen.brainQueries.length = 0
    seen.grounding = null
    seen.analyze = null
    logged.length = 0
    spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logged.push(args.map(String).join(' '))
      })
    )
    const ring = createScreenRing()
    ring.push({
      text: `Aldermoor ${CANARY} forecast board`,
      capturedAt: Date.now() - 2_000,
      confirmedAt: Date.now(),
      hash: 1,
      windowId: 'w1'
    })
    publishScreenRing(ring)
  })

  afterEach(() => {
    publishScreenRing(null)
    for (const spy of spies) spy.mockRestore()
  })

  it('a consented check adds fresh screen terms to the local Brain query as OR words', async () => {
    boot()
    await runCheck()
    expect(seen.brainQueries).toHaveLength(1)
    const query = seen.brainQueries[0]!
    expect(query.startsWith('Globex Globex renewal timing is the worry')).toBe(true)
    expect(query).toContain(` OR ${CANARY}`)
    expect(query).toContain(' OR aldermoor')
  })

  it('the canary never reaches the facts for the coach model, a custom connection, company intel or a log', async () => {
    const { intelFetch, callTool } = boot()
    const facts = await runCheck()
    expect(seen.brainQueries[0]).toContain(CANARY)
    expect(JSON.stringify(facts)).not.toContain(CANARY)
    expect(JSON.stringify(facts)).toContain('Globex renewal is due in March')
    expect(JSON.stringify(callTool.mock.calls)).not.toContain(CANARY)
    expect(JSON.stringify(intelFetch.mock.calls)).not.toContain(CANARY)
    expect(logged.join('\n')).not.toContain(CANARY)
  })

  it.each([
    ['the coach is off', { liveCoach: false }],
    ['background screen context is off', { background: false }],
    ['the organisation turned coaching off', { coachingAllowed: false }]
  ])('no screen term joins the query when %s', async (_label, opts) => {
    boot(opts)
    await runCheck()
    expect(seen.brainQueries[0]).not.toContain(CANARY)
    expect(seen.brainQueries[0]).not.toContain(' OR ')
  })

  it('screen text older than a minute does not steer the lookup', async () => {
    const ring = createScreenRing()
    ring.push({
      text: `${CANARY} board`,
      capturedAt: Date.now() - 61_000,
      confirmedAt: Date.now(),
      hash: 2,
      windowId: 'w1'
    })
    publishScreenRing(ring)
    boot()
    await runCheck()
    expect(seen.brainQueries[0]).not.toContain(CANARY)
  })

  it('no reader running leaves the transcript query unchanged', async () => {
    publishScreenRing(null)
    boot()
    await runCheck()
    expect(seen.brainQueries[0]).toBe('Globex Globex renewal timing is the worry')
  })

  it('a 5 ms budget overrun drops the screen terms and keeps the transcript query alone', async () => {
    let t = 0
    boot({
      screenClock: () => {
        t += 5
        return t
      }
    })
    await runCheck()
    expect(seen.brainQueries[0]).toBe('Globex Globex renewal timing is the worry')
  })
})
