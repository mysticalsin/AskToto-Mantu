import { describe, expect, it, vi } from 'vitest'
import type { BriefFact, BriefInput, CoachBrief } from '@shared/live-coach/brief'
import type { SealedScope } from '../../infra/storage/sealed-scoped-store'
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
    /** The meetings the calendar says are under way. */
    underWay?: Counterpart[]
    allowed?: boolean
    live?: boolean
    read?: BrainBriefRead
    cached?: CoachBrief | null
    /** The guard the saved brief was stored under. */
    cachedGuard?: string
    /** What the brain answers for its guard; null is a brain that cannot answer for the owner. */
    guard?: string | null
    /** A brain read that never answers in time. */
    slowRead?: boolean
    buildLimitMs?: number
    news?: (meeting: { title: string; startMs: number; endMs?: number; domains?: readonly string[] }) => Promise<readonly BriefFact[]>
  } = {}
) {
  const brain = {
    read: vi.fn(async (): Promise<BrainBriefRead> => {
      if (options.slowRead) await new Promise((r) => setTimeout(r, 400))
      return options.read ?? { kind: 'ready', input: INPUT }
    }),
    guard: vi.fn(async () => (options.guard === undefined ? 'g1' : options.guard))
  } satisfies BrainBriefPort
  const counterpart = {
    next: vi.fn(async () => (options.next === undefined ? NEXT : options.next)),
    underWay: vi.fn(async (): Promise<Counterpart[]> => options.underWay ?? [])
  }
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
    now: () => NOW,
    ...(options.buildLimitMs ? { buildLimitMs: options.buildLimitMs } : {}),
    ...(options.news ? { news: options.news } : {})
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

  it('is empty when the brain holds nothing for the meeting, and says only the title, time and company', async () => {
    const empty: BriefInput = { ...INPUT, lastMeeting: null, commitments: [], people: [], objections: [] }
    await expect(service({ read: { kind: 'ready', input: empty } }).svc.get()).resolves.toEqual({
      kind: 'empty',
      title: NEXT.title,
      startMs: NEXT.startMs,
      company: 'Acme Corp'
    })
    await expect(service({ read: { kind: 'empty' } }).svc.get()).resolves.toEqual({
      kind: 'empty',
      title: NEXT.title,
      startMs: NEXT.startMs
    })
  })

  it('adds cited headlines and leaves competitors and CRM empty', async () => {
    const news = vi.fn(async () => [{ text: 'Acme opens Lyon office', source: 'Reuters', date: '2026-11-12' }])
    const result = await service({ news }).svc.get()
    expect(result.kind).toBe('ready')
    if (result.kind !== 'ready') return
    expect(result.brief.news).toEqual([{ text: 'Acme opens Lyon office', source: 'Reuters', date: '2026-11-12' }])
    expect(result.brief.competitors).toEqual([])
    expect(result.brief.crm).toEqual([])
    expect(result.brief.questions.some((q) => q.includes('Lyon'))).toBe(false)
    expect(news).toHaveBeenCalledWith({ title: NEXT.title, startMs: NEXT.startMs, endMs: NEXT.endMs, domains: undefined })
  })

  it('keeps news empty when the read returns nothing or fails', async () => {
    const none = await service({ news: async () => [] }).svc.get()
    expect(none.kind === 'ready' && none.brief.news).toEqual([])
    const failed = await service({ news: async () => Promise.reject(new Error('off')) }).svc.get()
    expect(failed.kind === 'ready' && failed.brief.news).toEqual([])
  })

  it('shows headlines when the brain has nothing else', async () => {
    const news = async () => [{ text: 'Acme opens Lyon office', source: 'Reuters', date: '2026-11-12' }]
    const result = await service({ read: { kind: 'empty' }, news }).svc.get()
    expect(result.kind).toBe('ready')
    if (result.kind !== 'ready') return
    expect(result.brief.news).toEqual([{ text: 'Acme opens Lyon office', source: 'Reuters', date: '2026-11-12' }])
    expect(result.brief.company).toBeNull()
    expect(result.brief.commitments).toEqual([])
    expect(result.brief.competitors).toEqual([])
    expect(result.brief.crm).toEqual([])
  })

  it('does not ask company intel while coaching is off, the meeting is restricted, or the brain cannot answer', async () => {
    const news = vi.fn(async () => [{ text: 'Acme opens Lyon office', source: 'Reuters', date: '2026-11-12' }])
    await service({ allowed: false, news }).svc.get()
    await service({ next: { ...NEXT, restricted: true }, news }).svc.get()
    await service({ read: { kind: 'unavailable' }, news }).svc.get()
    expect(news).not.toHaveBeenCalled()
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
        counterpart: { next: async () => NEXT, underWay: async () => [] },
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

  describe('a saved brief is bound to the owner it was built for', () => {
    const scopeOf = (letter: string): SealedScope => ({
      partitionId: letter.repeat(24),
      ownerKey: letter.repeat(64),
      tenantKey: 'f'.repeat(64)
    })
    function owned(scope: { value: SealedScope | null }, onRead?: () => void) {
      const saved: { brief: CoachBrief; guard: string; scope: SealedScope | undefined }[] = []
      const store = {
        get: vi.fn(async (key: string, _freshMs: number, guard: string, _scope?: SealedScope) => {
          const found = saved.find((s) => s.brief.meetingKey === key && s.guard === guard)
          return found ? found.brief : null
        }),
        put: vi.fn(async (brief: CoachBrief, guard: string, forScope?: SealedScope) => {
          saved.push({ brief, guard, scope: forScope })
        })
      } satisfies BriefCachePort
      const brain = {
        read: vi.fn(async (): Promise<BrainBriefRead> => {
          onRead?.()
          return { kind: 'ready', input: INPUT }
        }),
        guard: vi.fn(async () => 'ok:none')
      } satisfies BrainBriefPort
      const svc = createBriefService({
        brain,
        counterpart: { next: async () => NEXT, underWay: async () => [] },
        coachingAllowed: () => true,
        callLive: () => false,
        store,
        now: () => NOW,
        scope: () => scope.value
      })
      return { svc, brain, store, saved }
    }

    it('puts the partition and the owner into the guard and hands the scope to the store', async () => {
      const a = scopeOf('a')
      const { svc, store } = owned({ value: a })
      await svc.get()
      const guard = store.get.mock.calls[0]![2]
      expect(guard).toContain(a.partitionId)
      expect(guard).toContain(a.ownerKey)
      expect(store.get.mock.calls[0]![3]).toEqual(a)
      expect(store.put.mock.calls[0]![1]).toBe(guard)
      expect(store.put.mock.calls[0]![2]).toEqual(a)
    })

    it('an owner who changes between the read and the save leaves a brief only the first owner can reach', async () => {
      const scope = { value: scopeOf('a') as SealedScope | null }
      const { svc, brain, saved } = owned(scope, () => {
        scope.value = scopeOf('b')
      })
      await svc.get()
      expect(saved).toHaveLength(1)
      expect(saved[0]!.scope).toEqual(scopeOf('a'))
      expect(saved[0]!.guard).toContain(scopeOf('a').ownerKey)
      expect(saved[0]!.guard).not.toContain(scopeOf('b').ownerKey)
      await svc.get()
      expect(brain.read).toHaveBeenCalledTimes(2)
    })

    it('answers unavailable, reading nothing, while no owner is in force', async () => {
      const { svc, brain, store } = owned({ value: null })
      await expect(svc.get()).resolves.toEqual({ kind: 'unavailable' })
      expect(brain.read).not.toHaveBeenCalled()
      expect(store.get).not.toHaveBeenCalled()
    })
  })

  describe('the timer builds the brief even while a call is recording', () => {
    it('saves it, shows nothing, and the next ask during the call is still unavailable', async () => {
      const { svc, brain, store } = service({ live: true })
      await expect(svc.refresh(NEXT.meetingKey, { cacheOnly: true })).resolves.toEqual({ kind: 'unavailable' })
      expect(brain.read).toHaveBeenCalledTimes(1)
      expect(store.put).toHaveBeenCalledTimes(1)
      await expect(svc.get()).resolves.toEqual({ kind: 'unavailable' })
      await expect(svc.refresh()).resolves.toEqual({ kind: 'unavailable' })
      expect(brain.read).toHaveBeenCalledTimes(1)
    })

    it('still builds nothing while coaching is off', async () => {
      const { svc, brain } = service({ live: true, allowed: false })
      await svc.refresh(NEXT.meetingKey, { cacheOnly: true })
      expect(brain.read).not.toHaveBeenCalled()
    })

    it('with no call it answers as a refresh does', async () => {
      const { svc } = service()
      await expect(svc.refresh(NEXT.meetingKey, { cacheOnly: true })).resolves.toMatchObject({ kind: 'ready' })
    })
  })

  describe('in progress', () => {
    const RUNNING: Counterpart = { ...NEXT, startMs: NOW - 60_000 }

    it('is true for the meeting the calendar says is under way, and reads no brain and no saved brief', async () => {
      const { svc, brain, store, counterpart } = service({ underWay: [RUNNING] })
      await expect(svc.inProgress(RUNNING.meetingKey)).resolves.toBe(true)
      expect(counterpart.underWay).toHaveBeenCalledWith(NOW)
      expect(brain.read).not.toHaveBeenCalled()
      expect(brain.guard).not.toHaveBeenCalled()
      expect(store.get).not.toHaveBeenCalled()
      expect(store.put).not.toHaveBeenCalled()
    })

    describe('back to back meetings', () => {
      const EARLIER: Counterpart = { ...NEXT, meetingKey: '1699998000000', startMs: NOW - 30 * 60_000 }
      const SOON: Counterpart = { ...NEXT, meetingKey: '1700000060000', startMs: NOW + 60_000 }
      const LATER_STARTED: Counterpart = { ...NEXT, meetingKey: '1699999700000', startMs: NOW - 5_000 }

      it('does not confirm a later meeting in the early-join window while an earlier one is still open', async () => {
        const { svc } = service({ underWay: [EARLIER, SOON] })
        await expect(svc.inProgress(SOON.meetingKey)).resolves.toBe(false)
        await expect(svc.inProgress(EARLIER.meetingKey)).resolves.toBe(true)
      })

      it('confirms only the latest meeting that has already started', async () => {
        const { svc } = service({ underWay: [EARLIER, LATER_STARTED, SOON] })
        await expect(svc.inProgress(LATER_STARTED.meetingKey)).resolves.toBe(true)
        await expect(svc.inProgress(EARLIER.meetingKey)).resolves.toBe(false)
        await expect(svc.inProgress(SOON.meetingKey)).resolves.toBe(false)
      })

      it('confirms a meeting about to start when no earlier meeting is still open', async () => {
        const { svc } = service({ underWay: [SOON] })
        await expect(svc.inProgress(SOON.meetingKey)).resolves.toBe(true)
      })

      it('does not depend on the order the calendar lists the meetings in', async () => {
        const { svc } = service({ underWay: [SOON, LATER_STARTED, EARLIER] })
        await expect(svc.inProgress(LATER_STARTED.meetingKey)).resolves.toBe(true)
        await expect(svc.inProgress(SOON.meetingKey)).resolves.toBe(false)
      })
    })

    it('is false for a meeting that is not under way', async () => {
      const { svc } = service({ underWay: [{ ...RUNNING, meetingKey: '1699999999000' }] })
      await expect(svc.inProgress(RUNNING.meetingKey)).resolves.toBe(false)
    })

    it('is false with nothing under way', async () => {
      await expect(service({ underWay: [] }).svc.inProgress(RUNNING.meetingKey)).resolves.toBe(false)
    })

    it('is false for a restricted event', async () => {
      const { svc } = service({ underWay: [{ ...RUNNING, restricted: true }] })
      await expect(svc.inProgress(RUNNING.meetingKey)).resolves.toBe(false)
    })

    it('is false while coaching is off, without asking the calendar', async () => {
      const { svc, counterpart } = service({ underWay: [RUNNING], allowed: false })
      await expect(svc.inProgress(RUNNING.meetingKey)).resolves.toBe(false)
      expect(counterpart.underWay).not.toHaveBeenCalled()
    })

    it('is false when there is no owner, without asking the calendar', async () => {
      const counterpart = { next: async () => RUNNING, underWay: vi.fn(async () => [RUNNING]) }
      const svc = createBriefService({
        brain: { read: vi.fn(), guard: vi.fn() } as never,
        counterpart,
        coachingAllowed: () => true,
        callLive: () => true,
        store: { get: vi.fn(), put: vi.fn() } as never,
        now: () => NOW,
        scope: () => null
      })
      await expect(svc.inProgress(RUNNING.meetingKey)).resolves.toBe(false)
      expect(counterpart.underWay).not.toHaveBeenCalled()
    })

    it('is false when the calendar throws', async () => {
      const svc = createBriefService({
        brain: { read: vi.fn(), guard: vi.fn() } as never,
        counterpart: {
          next: async () => RUNNING,
          underWay: async () => {
            throw new Error('boom')
          }
        },
        coachingAllowed: () => true,
        callLive: () => false,
        store: { get: vi.fn(), put: vi.fn() } as never,
        now: () => NOW
      })
      await expect(svc.inProgress(RUNNING.meetingKey)).resolves.toBe(false)
    })

    it('returns the active meeting end, and null when the meeting is restricted or missing', async () => {
      const endMs = NOW + 20 * 60_000
      const running = { ...RUNNING, endMs }
      const { svc } = service({ underWay: [running] })
      const info = svc.inProgressInfo
      if (!info) throw new Error('inProgressInfo missing')
      await expect(info(running.meetingKey)).resolves.toEqual({ inProgress: true, plannedEndMs: endMs })
      await expect(info()).resolves.toEqual({ inProgress: true, plannedEndMs: endMs })
      await expect(info('1699999999000')).resolves.toEqual({ inProgress: false, plannedEndMs: endMs })
      const restricted = service({ underWay: [{ ...running, restricted: true }] })
      const restrictedInfo = restricted.svc.inProgressInfo
      if (!restrictedInfo) throw new Error('inProgressInfo missing')
      await expect(restrictedInfo()).resolves.toEqual({ inProgress: false, plannedEndMs: null })
      const none = service({ underWay: [] }).svc.inProgressInfo
      if (!none) throw new Error('inProgressInfo missing')
      await expect(none()).resolves.toEqual({
        inProgress: false,
        plannedEndMs: null
      })
      await expect(svc.inProgress(running.meetingKey)).resolves.toBe(true)
    })

    it('is a no with a null end when the calendar throws', async () => {
      const svc = createBriefService({
        brain: { read: vi.fn(), guard: vi.fn() } as never,
        counterpart: {
          next: async () => RUNNING,
          underWay: async () => {
            throw new Error('boom')
          }
        },
        coachingAllowed: () => true,
        callLive: () => false,
        store: { get: vi.fn(), put: vi.fn() } as never,
        now: () => NOW
      })
      await expect(svc.inProgressInfo?.()).resolves.toEqual({ inProgress: false, plannedEndMs: null })
    })
  })
  it('a slow brain read is cut off at the limit: the saved brief answers, whatever its age, and the build finishes behind it', async () => {
    const saved: CoachBrief = { ...(await service().svc.get().then((r) => (r.kind === 'ready' ? r.brief : (undefined as never)))), refreshedAtMs: NOW - 3_600_000 }
    const { svc, store } = service({ slowRead: true, buildLimitMs: 50, cached: saved })
    const t0 = Date.now()
    const result = await svc.refresh()
    expect(Date.now() - t0).toBeLessThan(300)
    expect(result).toEqual({ kind: 'ready', brief: saved })
    expect(store.get).toHaveBeenCalledWith(NEXT.meetingKey, expect.any(Number), 'g1')
    await new Promise((r) => setTimeout(r, 450))
    expect(store.put).toHaveBeenCalled()
  })
  it('a slow read with nothing saved is unavailable at the limit, not a wait', async () => {
    const { svc } = service({ slowRead: true, buildLimitMs: 50 })
    const t0 = Date.now()
    expect(await svc.get()).toEqual({ kind: 'unavailable' })
    expect(Date.now() - t0).toBeLessThan(300)
  })
})
