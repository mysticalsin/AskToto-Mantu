import { describe, expect, it, vi } from 'vitest'
import type { ConsentState } from '@shared/live-coach/consent'
import { COACH_SOURCES_IPC, type CoachSourceStatus, type CoachSourceTip } from '@shared/live-coach/sources'
import { registerLiveCoachIpc } from './live-coach-ipc'
import { SenderRefusal, type AuthorizeSender } from './sender-auth'

const START = 1_700_000_000_000
const TIP: CoachSourceTip = { kind: 'reference', sourceId: 'spotlight-ref', title: 'Acme', why: 'same sector' }
const ROW: CoachSourceStatus = {
  id: 'spotlight-ref',
  label: 'Spotlight Ref',
  role: 'read',
  slot: true,
  connected: false,
  allowed: false,
  note: 'not-connected'
}

function harness(o: { refuse?: boolean; signedIn?: boolean; allowed?: boolean; consent?: ConsentState; noSources?: boolean } = {}) {
  const handlers = new Map<string, (event: unknown, raw?: unknown) => Promise<unknown>>()
  const surfaces: Array<{ surface: string; requireOwner: boolean; allowedFrames: string }> = []
  const sources = { list: vi.fn(async () => [ROW]), query: vi.fn(async () => [TIP]) }
  registerLiveCoachIpc({
    ipcMain: { handle: (channel: string, fn: never) => void handlers.set(channel, fn) },
    authorizeSender: ((_e: unknown, s: { surface: string; requireOwner: boolean; allowedFrames: string }) => {
      surfaces.push(s)
      if (o.refuse) throw new SenderRefusal('wrong-window', s.surface)
      return null
    }) as unknown as AuthorizeSender,
    requireAuth: () => o.signedIn ?? true,
    analyze: (async () => ({ kind: 'unavailable' })) as never,
    coachingAllowed: () => o.allowed ?? true,
    coachingOff: () => false,
    modelReady: () => false,
    consent: { get: async () => o.consent ?? 'accepted', set: async () => true },
    brief: { get: async () => ({ kind: 'empty' }), refresh: async () => ({ kind: 'empty' }), inProgress: async () => false } as never,
    ...(o.noSources ? {} : { sources })
  })
  const ev = { sender: { id: 1 } }
  return {
    sources,
    surfaces,
    channels: () => [...handlers.keys()],
    list: () => handlers.get(COACH_SOURCES_IPC.list)!(ev),
    query: (raw: unknown = { meetingStartedAt: START, company: 'Globex', topics: ['invoices'] }) =>
      handlers.get(COACH_SOURCES_IPC.query)!(ev, raw)
  }
}

describe('live coach sources IPC', () => {
  it('lists the connections for the owner window only', async () => {
    const h = harness()
    expect(await h.list()).toEqual({ sources: [ROW] })
    expect(h.surfaces.find((s) => s.surface === 'live-coach.sources-list')).toMatchObject({
      requireOwner: true,
      allowedFrames: 'main-window-top'
    })
  })
  it('refuses another sender before anything runs', async () => {
    const h = harness({ refuse: true })
    await expect(h.list()).rejects.toBeInstanceOf(SenderRefusal)
    await expect(h.query()).rejects.toBeInstanceOf(SenderRefusal)
    expect(h.sources.list).not.toHaveBeenCalled()
    expect(h.sources.query).not.toHaveBeenCalled()
  })
  it('answers a tip for an accepted meeting', async () => {
    const h = harness()
    expect(await h.query()).toEqual({ tips: [TIP] })
    expect(h.surfaces.find((s) => s.surface === 'live-coach.sources-query')).toMatchObject({ requireOwner: true })
  })
  it.each([
    ['signed out', { signedIn: false }],
    ['the organisation turned coaching off', { allowed: false }],
    ['no recorded yes for the meeting', { consent: 'unset' as const }],
    ['a refused meeting', { consent: 'refused' as const }]
  ])('asks no connection when %s', async (_name, opts) => {
    const h = harness(opts)
    expect(await h.query()).toEqual({ tips: [] })
    expect(h.sources.query).not.toHaveBeenCalled()
  })
  it('asks no connection for a malformed or oversized request', async () => {
    const h = harness()
    for (const raw of [null, {}, { meetingStartedAt: START }, { meetingStartedAt: START, query: 'x'.repeat(601) }, { meetingStartedAt: START, query: 'q', extra: 1 }]) {
      expect(await h.query(raw)).toEqual({ tips: [] })
    }
    expect(h.sources.query).not.toHaveBeenCalled()
  })
  it('registers nothing when no sources module is given', () => {
    expect(harness({ noSources: true }).channels()).not.toContain(COACH_SOURCES_IPC.list)
  })
})
