import { describe, expect, it, vi } from 'vitest'
import type { BriefInput, CoachBrief } from '@shared/live-coach/brief'
import type { BrainBriefPort, BrainBriefRead } from './brief-brain-port'
import { BRIEF_CACHE_FRESH_MS, createBriefService, type BriefCachePort } from './brief-service'
import type { Counterpart } from './counterpart'

const NOW = 1_700_000_000_000
const NEXT: Counterpart = {
  meetingKey: '1700000480000',
  title: 'Acme weekly sync',
  startMs: NOW + 480_000,
  orgs: [],
  restricted: false
}
const INPUT: BriefInput = {
  meetingKey: NEXT.meetingKey,
  company: 'Acme Corp',
  lastMeeting: { text: 'Acme kickoff', source: 'Acme kickoff', date: '2026-11-10' },
  commitments: [{ by: 'them', fact: { text: 'Send the questionnaire', source: 'Acme kickoff', date: '2026-11-10' } }],
  people: [{ name: 'Dana Reyes', role: 'VP Operations' }],
  objections: []
}

function service(
  options: {
    next?: Counterpart | null
    allowed?: boolean
    live?: boolean
    read?: BrainBriefRead
    cached?: CoachBrief | null
    /** The guard the saved brief was stored under. */
    cachedGuard?: string
    /** What the brain answers for its guard; null is a brain that cannot answer for the owner. */
    guard?: string | null
  } = {}
) {
  const brain = {
    read: vi.fn(async (): Promise<BrainBriefRead> => options.read ?? { kind: 'ready', input: INPUT }),
    guard: vi.fn(async () => (options.guard === undefined ? 'g1' : options.guard))
  } satisfies BrainBriefPort
  const counterpart = { next: vi.fn(async () => (options.next === undefined ? NEXT : options.next)) }
  const store = {
    get: vi.fn(async (_key: string, _freshMs: number, guard: string) =>
      options.cached && guard === (options.cachedGuard ?? 'g1') ? options.cached : null
    ),
    put: vi.fn(async (_brief: CoachBrief, _guard: string) => undefined)
  } satisfies BriefCachePort
  const svc = createBriefService({
    brain,
    counterpart,
    coachingAllowed: () => options.allowed ?? true,
    callLive: () => options.live ?? false,
    store,
    now: () => NOW
  })
  return { svc, brain, counterpart, store }
}

describe('brief service', () => {
  it('builds a cited brief for the next meeting and saves it', async () => {
    const { svc, store } = service()
    const result = await svc.get()
    expect(result.kind).toBe('ready')
    if (result.kind !== 'ready') return
    expect(result.brief.refreshedAtMs).toBe(NOW)
    expect(result.brief.commitments[0]!.fact.source).toBe('Acme kickoff')
    expect(store.put).toHaveBeenCalledWith(result.brief, 'g1')
  })

  it('a restricted event is empty and the brain is never read', async () => {
    const { svc, brain } = service({ next: { ...NEXT, restricted: true } })
    await expect(svc.get()).resolves.toEqual({ kind: 'empty' })
    await expect(svc.refresh()).resolves.toEqual({ kind: 'empty' })
    expect(brain.read).not.toHaveBeenCalled()
  })

  it('answers unavailable without reading the calendar or the brain while coaching is off', async () => {
    const { svc, brain, counterpart } = service({ allowed: false })
    await expect(svc.get()).resolves.toEqual({ kind: 'unavailable' })
    expect(counterpart.next).not.toHaveBeenCalled()
    expect(brain.read).not.toHaveBeenCalled()
  })

  it('answers unavailable while a call is live', async () => {
    const { svc, brain, counterpart } = service({ live: true })
    await expect(svc.get()).resolves.toEqual({ kind: 'unavailable' })
    await expect(svc.refresh()).resolves.toEqual({ kind: 'unavailable' })
    expect(counterpart.next).not.toHaveBeenCalled()
    expect(brain.read).not.toHaveBeenCalled()
  })

  it('is empty when there is no meeting, or when another meeting is asked for', async () => {
    await expect(service({ next: null }).svc.get()).resolves.toEqual({ kind: 'empty' })
    await expect(service().svc.get('1')).resolves.toEqual({ kind: 'empty' })
  })

  it('passes a brain that cannot answer for the owner on as unavailable', async () => {
    const { svc } = service({ read: { kind: 'unavailable' } })
    await expect(svc.get()).resolves.toEqual({ kind: 'unavailable' })
  })

  it('is empty when the brain holds nothing for the meeting', async () => {
    const empty: BriefInput = { ...INPUT, lastMeeting: null, commitments: [], people: [], objections: [] }
    await expect(service({ read: { kind: 'ready', input: empty } }).svc.get()).resolves.toEqual({ kind: 'empty' })
    await expect(service({ read: { kind: 'empty' } }).svc.get()).resolves.toEqual({ kind: 'empty' })
  })

  it('shows a fresh saved brief on get, and rebuilds it on refresh', async () => {
    const first = await service().svc.get()
    expect(first.kind).toBe('ready')
    if (first.kind !== 'ready') return
    const cached = { ...first.brief, company: 'Saved Corp' }
    const { svc, brain, store } = service({ cached })
    const shown = await svc.get()
    expect(shown.kind === 'ready' && shown.brief.company).toBe('Saved Corp')
    expect(brain.read).not.toHaveBeenCalled()
    expect(store.get).toHaveBeenCalledWith(NEXT.meetingKey, BRIEF_CACHE_FRESH_MS, 'g1')
    const rebuilt = await svc.refresh()
    expect(rebuilt.kind === 'ready' && rebuilt.brief.company).toBe('Acme Corp')
    expect(brain.read).toHaveBeenCalledTimes(1)
  })

  describe('a saved brief is shown only under the brain guard it was saved with', () => {
    /** A store that keeps what it is given, as the sealed one does, and answers a hit only for the same guard. */
    function keeping() {
      const saved = new Map<string, { brief: CoachBrief; guard: string }>()
      const store: BriefCachePort = {
        get: vi.fn(async (key: string, _freshMs: number, guard: string) => {
          const found = saved.get(key)
          return found && found.guard === guard ? found.brief : null
        }),
        put: vi.fn(async (brief: CoachBrief, guard: string) => void saved.set(brief.meetingKey, { brief, guard }))
      }
      return store
    }
    function kept(guard: { value: string | null }) {
      const brain = {
        read: vi.fn(async (): Promise<BrainBriefRead> => ({ kind: 'ready', input: INPUT })),
        guard: vi.fn(async () => guard.value)
      } satisfies BrainBriefPort
      const svc = createBriefService({
        brain,
        counterpart: { next: async () => NEXT },
        coachingAllowed: () => true,
        callLive: () => false,
        store: keeping(),
        now: () => NOW
      })
      return { svc, brain }
    }

    it('the same guard is a hit', async () => {
      const { svc, brain } = kept({ value: 'ok:none' })
      await svc.get()
      await svc.get()
      expect(brain.read).toHaveBeenCalledTimes(1)
    })

    it('a confidential flip changes the guard, so the brief is rebuilt', async () => {
      const guard = { value: 'ok:none' as string | null }
      const { svc, brain } = kept(guard)
      await svc.get()
      guard.value = 'ok:one-more'
      await svc.get()
      expect(brain.read).toHaveBeenCalledTimes(2)
    })

    it('a recall status change changes the guard, so the brief is rebuilt', async () => {
      const guard = { value: 'ok:none' as string | null }
      const { svc, brain } = kept(guard)
      await svc.get()
      guard.value = 'partition-empty:none'
      await svc.get()
      expect(brain.read).toHaveBeenCalledTimes(2)
    })

    it('a brain that cannot give its guard is unavailable and nothing is read from the saved briefs', async () => {
      const { svc, brain, store } = service({ guard: null, cached: undefined })
      await expect(svc.get()).resolves.toEqual({ kind: 'unavailable' })
      expect(brain.read).not.toHaveBeenCalled()
      expect(store.get).not.toHaveBeenCalled()
    })
  })

  it('asks for the meeting in progress only when the ask is on demand, and the timer does not', async () => {
    const { svc, counterpart } = service()
    await svc.get()
    await svc.refresh()
    expect(counterpart.next).toHaveBeenCalledWith(NOW, { inProgress: true })
  })

  it('still answers when the saved brief cannot be written', async () => {
    const { svc, store } = service()
    store.put.mockRejectedValueOnce(new Error('disk'))
    await expect(svc.get()).resolves.toMatchObject({ kind: 'ready' })
  })
})
