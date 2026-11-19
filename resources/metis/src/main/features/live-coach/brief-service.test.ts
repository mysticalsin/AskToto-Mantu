import { describe, expect, it, vi } from 'vitest'
import type { BriefInput, CoachBrief } from '@shared/live-coach/brief'
import type { BrainBriefPort, BrainBriefRead } from './brief-brain-port'
import { BRIEF_CACHE_FRESH_MS, createBriefService, type BriefCachePort } from './brief-service'
import type { Counterpart } from './counterpart'

// The brief must never touch document grants or the ambient screen: both are spied, and neither may be called.
const grantSpies = vi.hoisted(() => ({ createDocumentGrants: vi.fn(), applyAmbientScreenContext: vi.fn() }))
vi.mock('../context-grants/document-grants', () => ({ createDocumentGrants: grantSpies.createDocumentGrants }))
vi.mock('../context-grants/ambient-screen', () => ({
  applyAmbientScreenContext: grantSpies.applyAmbientScreenContext
}))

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
  } = {}
) {
  const brain = {
    read: vi.fn(async (): Promise<BrainBriefRead> => options.read ?? { kind: 'ready', input: INPUT })
  } satisfies BrainBriefPort
  const counterpart = { next: vi.fn(async () => (options.next === undefined ? NEXT : options.next)) }
  const store = {
    get: vi.fn(async () => options.cached ?? null),
    put: vi.fn(async () => undefined)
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
    expect(store.put).toHaveBeenCalledWith(result.brief)
  })

  it('never calls document grants or the ambient screen', async () => {
    const { svc } = service()
    const result = await svc.get()
    await svc.refresh()
    expect(result.kind).toBe('ready')
    expect(grantSpies.createDocumentGrants).not.toHaveBeenCalled()
    expect(grantSpies.applyAmbientScreenContext).not.toHaveBeenCalled()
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
    expect(store.get).toHaveBeenCalledWith(NEXT.meetingKey, BRIEF_CACHE_FRESH_MS)
    const rebuilt = await svc.refresh()
    expect(rebuilt.kind === 'ready' && rebuilt.brief.company).toBe('Acme Corp')
    expect(brain.read).toHaveBeenCalledTimes(1)
  })

  it('still answers when the saved brief cannot be written', async () => {
    const { svc, store } = service()
    store.put.mockRejectedValueOnce(new Error('disk'))
    await expect(svc.get()).resolves.toMatchObject({ kind: 'ready' })
  })
})
