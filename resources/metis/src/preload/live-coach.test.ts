import { describe, expect, it, vi } from 'vitest'
import { LIVE_COACH_IPC, type CoachAnalyzeRequest } from '../shared/live-coach/analysis'
import { COACH_SOURCES_IPC } from '../shared/live-coach/sources'
import { BRIEF_DUE_EVENT } from '../shared/live-coach/brief'
import { QA_CHANNELS, QA_EVENT_SOURCE } from '../shared/live-coach/qa'
import { createLiveCoachPreloadApi, createLiveCoachQaApi, exposeLiveCoachQa } from './live-coach'

const REQUEST: CoachAnalyzeRequest = {
  meetingStartedAt: 1_700_000_000_000,
  lines: [{ speaker: 'them', text: 'the weekly reporting eats two days', t: 1_700_000_005_000 }],
  open: ['pain']
}

/** The launch arguments main adds only for an unpackaged run with the harness flag. */
const QA_ARGV = ['electron', '.', '--metis-coach-qa']
const NO_WAIT = async (): Promise<void> => {}

describe('live coach preload bridge', () => {
  it('sends the request on the analyze channel and passes a valid reply through', async () => {
    const reply = {
      kind: 'ok',
      output: { checklist: [{ item: 'pain', quote: 'eats two days' }], captures: [] }
    }
    const invoke = vi.fn(async () => reply)
    const result = await createLiveCoachPreloadApi({ invoke }).liveCoach.analyze(REQUEST)
    expect(invoke).toHaveBeenCalledWith(LIVE_COACH_IPC.analyze, REQUEST)
    expect(result).toEqual(reply)
  })

  it('passes an unavailable reply through', async () => {
    const api = createLiveCoachPreloadApi({ invoke: vi.fn(async () => ({ kind: 'unavailable' })) })
    await expect(api.liveCoach.analyze(REQUEST)).resolves.toEqual({ kind: 'unavailable' })
  })

  it('a malformed reply is a failed check', async () => {
    const api = createLiveCoachPreloadApi({ invoke: vi.fn(async () => ({ kind: 'ok', output: 'nope' })) })
    await expect(api.liveCoach.analyze(REQUEST)).resolves.toEqual({ kind: 'failed' })
  })

  it('asks main on the model-ready channel and passes a clear answer through', async () => {
    const invoke = vi.fn(async () => ({ ready: true }))
    await expect(createLiveCoachPreloadApi({ invoke }).liveCoach.modelReady()).resolves.toBe(true)
    expect(invoke).toHaveBeenCalledWith('live-coach:model-ready')
    const no = createLiveCoachPreloadApi({ invoke: vi.fn(async () => ({ ready: false })) })
    await expect(no.liveCoach.modelReady()).resolves.toBe(false)
  })

  it('treats a malformed or failed model-ready answer as no', async () => {
    for (const reply of [{ ready: 'yes' }, { ready: true, extra: 1 }, 'nope', true, null]) {
      const api = createLiveCoachPreloadApi({ invoke: vi.fn(async () => reply) })
      await expect(api.liveCoach.modelReady()).resolves.toBe(false)
    }
    const failing = createLiveCoachPreloadApi({
      invoke: vi.fn(async () => {
        throw new Error('boom')
      })
    })
    await expect(failing.liveCoach.modelReady()).resolves.toBe(false)
  })

  it('asks main on the organisation status channel and passes the answer through', async () => {
    const invoke = vi.fn(async () => ({ coachingOff: true }))
    await expect(createLiveCoachPreloadApi({ invoke }).liveCoach.orgCoachingOff()).resolves.toBe(true)
    expect(invoke).toHaveBeenCalledWith(LIVE_COACH_IPC.orgStatus)
    const allowed = createLiveCoachPreloadApi({ invoke: vi.fn(async () => ({ coachingOff: false })) })
    await expect(allowed.liveCoach.orgCoachingOff()).resolves.toBe(false)
  })

  it('keeps the coach available when the organisation answer is malformed or the call fails', async () => {
    for (const reply of [{ coachingOff: 'yes' }, { coachingOff: true, extra: 1 }, 'nope', null]) {
      const api = createLiveCoachPreloadApi({ invoke: vi.fn(async () => reply) })
      await expect(api.liveCoach.orgCoachingOff()).resolves.toBe(false)
    }
    const failing = createLiveCoachPreloadApi({
      invoke: vi.fn(async () => {
        throw new Error('boom')
      })
    })
    await expect(failing.liveCoach.orgCoachingOff()).resolves.toBe(false)
  })

  it('sends the consent question and the answer on their own channels and passes a valid reply through', async () => {
    const invoke = vi.fn(async () => ({ state: 'accepted' }))
    const { liveCoach } = createLiveCoachPreloadApi({ invoke })
    await expect(liveCoach.consentGet('1700000000000')).resolves.toBe('accepted')
    expect(invoke).toHaveBeenLastCalledWith(LIVE_COACH_IPC.consentGet, { meetingKey: '1700000000000' })
    await expect(liveCoach.consentSet('1700000000000', 'accepted')).resolves.toBe('accepted')
    expect(invoke).toHaveBeenLastCalledWith(LIVE_COACH_IPC.consentSet, {
      meetingKey: '1700000000000',
      state: 'accepted'
    })
  })

  it('a malformed or failed consent reply is unset, never a yes', async () => {
    for (const reply of [{ state: 'yes' }, { state: 'accepted', extra: 1 }, 'accepted', null]) {
      const api = createLiveCoachPreloadApi({ invoke: vi.fn(async () => reply) })
      await expect(api.liveCoach.consentGet('1')).resolves.toBe('unset')
      await expect(api.liveCoach.consentSet('1', 'accepted')).resolves.toBe('unset')
    }
    const failing = createLiveCoachPreloadApi({
      invoke: vi.fn(async () => {
        throw new Error('boom')
      })
    })
    await expect(failing.liveCoach.consentGet('1')).resolves.toBe('unset')
    await expect(failing.liveCoach.consentSet('1', 'refused')).resolves.toBe('unset')
  })

  it('exposes the QA bridge only after main answers the probe with a yes', async () => {
    const expose = vi.fn()
    const invoke = vi.fn(async () => ({ ok: true }))
    await exposeLiveCoachQa({ invoke }, expose, vi.fn(), NO_WAIT, QA_ARGV)
    expect(invoke).toHaveBeenCalledWith(QA_CHANNELS.enabled)
    expect(expose).toHaveBeenCalledTimes(1)
    expect(Object.keys(expose.mock.calls[0][0]).sort()).toEqual([
      'feed',
      'seedBrain',
      'share',
      'start',
      'state',
      'stop'
    ])
  })

  it('exposes nothing when no handler exists (packaged build, flag unset) or main says no', async () => {
    const none = vi.fn()
    const missing = vi.fn(async () => {
      throw new Error('No handler registered')
    })
    await exposeLiveCoachQa({ invoke: missing }, none, vi.fn(), NO_WAIT, QA_ARGV)
    await exposeLiveCoachQa({ invoke: vi.fn(async () => ({ ok: false })) }, none, vi.fn(), NO_WAIT, QA_ARGV)
    await exposeLiveCoachQa({ invoke: vi.fn(async () => undefined) }, none, vi.fn(), NO_WAIT, QA_ARGV)
    expect(none).not.toHaveBeenCalled()
    expect(missing.mock.calls.length).toBeGreaterThan(1)
  })

  it('without the launch flag it sends no probe, exposes nothing and waits for nothing', async () => {
    const invoke = vi.fn(async () => ({ ok: true }))
    const expose = vi.fn()
    const wait = vi.fn(async () => {})
    await exposeLiveCoachQa({ invoke }, expose, vi.fn(), wait, ['electron', '--other-flag'])
    await exposeLiveCoachQa({ invoke }, expose, vi.fn(), wait, [])
    expect(invoke).not.toHaveBeenCalled()
    expect(expose).not.toHaveBeenCalled()
    expect(wait).not.toHaveBeenCalled()
  })

  it('tells the page whether the launch flag was present, and a page cannot change that answer', () => {
    const invoke = vi.fn()
    expect(createLiveCoachPreloadApi({ invoke }, QA_ARGV).liveCoach.qa).toBe(true)
    expect(createLiveCoachPreloadApi({ invoke }, ['electron']).liveCoach.qa).toBe(false)
    expect(createLiveCoachPreloadApi({ invoke }, ['electron', '--metis-coach-qa=1']).liveCoach.qa).toBe(false)
    expect(invoke).not.toHaveBeenCalled()
  })

  it('keeps asking until the owner is known, then exposes once', async () => {
    const expose = vi.fn()
    const invoke = vi
      .fn()
      .mockRejectedValueOnce(new Error('no owner yet'))
      .mockResolvedValueOnce({ ok: false })
      .mockResolvedValue({ ok: true })
    await exposeLiveCoachQa({ invoke }, expose, vi.fn(), NO_WAIT, QA_ARGV)
    expect(invoke).toHaveBeenCalledTimes(3)
    expect(expose).toHaveBeenCalledTimes(1)
  })

  it('start and stop post a meeting event to the page', () => {
    const post = vi.fn()
    const qa = createLiveCoachQaApi({ invoke: vi.fn() }, post)
    qa.start()
    qa.stop()
    expect(post).toHaveBeenNthCalledWith(1, { source: QA_EVENT_SOURCE, type: 'start' })
    expect(post).toHaveBeenNthCalledWith(2, { source: QA_EVENT_SOURCE, type: 'stop' })
  })

  it('fed lines reach the page only after main accepted them', async () => {
    const lines = [{ speaker: 'them' as const, text: 'the weekly reporting eats two days', t: 5 }]
    const post = vi.fn()
    const accepted = createLiveCoachQaApi({ invoke: vi.fn(async () => ({ ok: true })) }, post)
    await expect(accepted.feed(lines)).resolves.toEqual({ ok: true })
    expect(post).toHaveBeenCalledWith({ source: QA_EVENT_SOURCE, type: 'lines', lines })
    post.mockClear()
    const refused = createLiveCoachQaApi({ invoke: vi.fn(async () => ({ ok: false })) }, post)
    await expect(refused.feed(lines)).resolves.toEqual({ ok: false })
    expect(post).not.toHaveBeenCalled()
  })

  it('the share signal goes to main on its own channel', async () => {
    const invoke = vi.fn(async () => ({ ok: true }))
    await expect(createLiveCoachQaApi({ invoke }, vi.fn()).share('sharing')).resolves.toEqual({ ok: true })
    expect(invoke).toHaveBeenCalledWith(QA_CHANNELS.share, 'sharing')
  })

  it('the brain seed goes to main on its own channel', async () => {
    const invoke = vi.fn(async () => ({ ok: true }))
    await expect(createLiveCoachQaApi({ invoke }, vi.fn()).seedBrain('acme-account')).resolves.toEqual({ ok: true })
    expect(invoke).toHaveBeenCalledWith(QA_CHANNELS.seedBrain, 'acme-account')
  })

  describe('pre-call brief', () => {
    const brief = {
      kind: 'ready',
      brief: {
        meetingKey: '1700000600000',
        company: 'Acme Corp',
        refreshedAtMs: 1_700_000_000_000,
        lastMeeting: { text: 'Acme kickoff', source: 'Acme kickoff', date: '2026-11-10' },
        commitments: [],
        people: [],
        objections: [],
        competitors: [],
        news: [],
        crm: [],
        questions: []
      }
    }

    it('asks on its own channels and passes a valid reply through', async () => {
      const invoke = vi.fn(async () => brief)
      const { liveCoach } = createLiveCoachPreloadApi({ invoke })
      await expect(liveCoach.briefGet()).resolves.toEqual(brief)
      expect(invoke).toHaveBeenLastCalledWith(LIVE_COACH_IPC.briefGet, {})
      await expect(liveCoach.briefRefresh('1700000600000')).resolves.toEqual(brief)
      expect(invoke).toHaveBeenLastCalledWith(LIVE_COACH_IPC.briefRefresh, { meetingKey: '1700000600000' })
    })

    it('a malformed, unsourced or failed reply is unavailable', async () => {
      const unsourced = {
        ...brief,
        brief: { ...brief.brief, objections: [{ text: 'x', source: '', date: null }] }
      }
      for (const reply of [{ kind: 'maybe' }, unsourced, 'ready', null, { ...brief, extra: 1 }]) {
        const api = createLiveCoachPreloadApi({ invoke: vi.fn(async () => reply) })
        await expect(api.liveCoach.briefGet()).resolves.toEqual({ kind: 'unavailable' })
      }
      const failing = createLiveCoachPreloadApi({
        invoke: vi.fn(async () => {
          throw new Error('boom')
        })
      })
      await expect(failing.liveCoach.briefGet()).resolves.toEqual({ kind: 'unavailable' })
      await expect(failing.liveCoach.briefRefresh()).resolves.toEqual({ kind: 'unavailable' })
    })

    it('asks whether a meeting is the one under way, and only a clear yes is a yes', async () => {
      const invoke = vi.fn(async () => ({ inProgress: true }))
      const { liveCoach } = createLiveCoachPreloadApi({ invoke })
      await expect(liveCoach.briefInProgress('1700000600000')).resolves.toBe(true)
      expect(invoke).toHaveBeenLastCalledWith(LIVE_COACH_IPC.briefInProgress, { meetingKey: '1700000600000' })
      for (const reply of [{ inProgress: false }, { inProgress: 'yes' }, { inProgress: true, extra: 1 }, true, null]) {
        const api = createLiveCoachPreloadApi({ invoke: vi.fn(async () => reply) })
        await expect(api.liveCoach.briefInProgress('1700000600000')).resolves.toBe(false)
      }
      const failing = createLiveCoachPreloadApi({
        invoke: vi.fn(async () => {
          throw new Error('boom')
        })
      })
      await expect(failing.liveCoach.briefInProgress('1700000600000')).resolves.toBe(false)
    })

    it('reads plannedEndMs on the same channel, and a yes stays a yes when the end is present', async () => {
      const endMs = 1_700_000_600_000
      const invoke = vi.fn(async () => ({ inProgress: true, plannedEndMs: endMs }))
      const { liveCoach } = createLiveCoachPreloadApi({ invoke })
      await expect(liveCoach.briefInProgress('1700000600000')).resolves.toBe(true)
      await expect(liveCoach.briefInProgressDetail('1700000600000')).resolves.toEqual({
        inProgress: true,
        plannedEndMs: endMs
      })
      expect(invoke).toHaveBeenLastCalledWith(LIVE_COACH_IPC.briefInProgress, { meetingKey: '1700000600000' })
      const none = createLiveCoachPreloadApi({ invoke: vi.fn(async () => ({ inProgress: false, plannedEndMs: null })) })
      await expect(none.liveCoach.briefInProgressDetail('1700000600000')).resolves.toEqual({
        inProgress: false,
        plannedEndMs: null
      })
      for (const reply of [{ inProgress: 'yes', plannedEndMs: endMs }, { plannedEndMs: endMs }, null]) {
        const api = createLiveCoachPreloadApi({ invoke: vi.fn(async () => reply) })
        await expect(api.liveCoach.briefInProgressDetail('1700000600000')).resolves.toEqual({
          inProgress: false,
          plannedEndMs: null
        })
      }
      const failing = createLiveCoachPreloadApi({
        invoke: vi.fn(async () => {
          throw new Error('boom')
        })
      })
      await expect(failing.liveCoach.briefInProgressDetail('1700000600000')).resolves.toEqual({
        inProgress: false,
        plannedEndMs: null
      })
    })

    it('tells the page when main says a brief is ready, with the key only, and can stop listening', () => {
      const listeners: Array<(event: unknown, payload: unknown) => void> = []
      const on = vi.fn((_channel: string, fn: (event: unknown, payload: unknown) => void) => void listeners.push(fn))
      const removeListener = vi.fn()
      const { liveCoach } = createLiveCoachPreloadApi({ invoke: vi.fn(), on: on as never, removeListener })
      const heard = vi.fn()
      const stop = liveCoach.onBriefDue(heard)
      expect(on).toHaveBeenCalledWith(BRIEF_DUE_EVENT, expect.any(Function))
      listeners[0]!({}, { meetingKey: '1700000600000', secret: 'ignored' })
      listeners[0]!({}, { meetingKey: 'not a key' })
      listeners[0]!({}, null)
      expect(heard).toHaveBeenCalledTimes(1)
      expect(heard).toHaveBeenCalledWith('1700000600000')
      stop()
      expect(removeListener).toHaveBeenCalledWith(BRIEF_DUE_EVENT, listeners[0])
    })

    it('does not fail when the renderer has no event support', () => {
      const { liveCoach } = createLiveCoachPreloadApi({ invoke: vi.fn() })
      expect(() => liveCoach.onBriefDue(vi.fn())()).not.toThrow()
    })
  })

  it('a rejected invoke is a failed check', async () => {
    const api = createLiveCoachPreloadApi({
      invoke: vi.fn(async () => {
        throw new Error('boom')
      })
    })
    await expect(api.liveCoach.analyze(REQUEST)).resolves.toEqual({ kind: 'failed' })
  })

  describe('company intel', () => {
    const BRIEF = { company: 'Acme', generatedAtMs: 1, bullets: [{ text: 'x', tip: '', sourceId: 'gdelt-news', sourceName: 'Reuters', date: '2026-11-12', url: 'https://www.reuters.com/a' }] }
    it('sends a company name only, and reads a strict reply', async () => {
      const invoke = vi.fn(async () => ({ kind: 'ready', brief: BRIEF }))
      const { liveCoach } = createLiveCoachPreloadApi({ invoke })
      await expect(liveCoach.intelTest('Acme')).resolves.toMatchObject({ kind: 'ready' })
      expect(invoke).toHaveBeenCalledWith('company-intel:test', { company: 'Acme' })
    })
    it('an unreadable or rejected reply is nothing at all', async () => {
      const bad = createLiveCoachPreloadApi({ invoke: vi.fn(async () => ({ junk: true })) }).liveCoach
      await expect(bad.intelSources()).resolves.toEqual([])
      await expect(bad.intelCues({ meetingStartedAt: 1, mentions: [] })).resolves.toBeNull()
      await expect(bad.intelTest('Acme')).resolves.toEqual({ kind: 'off', brief: null })
      const down = createLiveCoachPreloadApi({ invoke: vi.fn(async () => { throw new Error('x') }) }).liveCoach
      await expect(down.intelCues({ meetingStartedAt: 1, mentions: [] })).resolves.toBeNull()
    })
    it('reads a held brief in a call', async () => {
      const { liveCoach } = createLiveCoachPreloadApi({ invoke: vi.fn(async () => ({ brief: BRIEF })) })
      await expect(liveCoach.intelCues({ meetingStartedAt: 1000, mentions: ['Acme Inc'] })).resolves.toEqual(BRIEF)
    })
  })

  it('refuses an invalid coach source request before invoke', async () => {
    const invoke = vi.fn(async () => ({ tips: [] }))
    const { liveCoach } = createLiveCoachPreloadApi({ invoke })
    const at = 1_700_000_000_000
    const bad = [
      { meetingStartedAt: at, query: 'the zebra quartet ships on the ninth of fog' },
      { meetingStartedAt: at, company: null, topics: [] },
      { meetingStartedAt: at, company: 'Northwind', topics: ['one two three four'] },
      { meetingStartedAt: at, company: 'Northwind', topics: ['a'.repeat(33)] },
      { meetingStartedAt: at, company: 'Northwind', topics: ['a', 'b', 'c', 'd'] }
    ]
    for (const request of bad) await expect(liveCoach.sourcesQuery(request as never)).resolves.toEqual([])
    expect(invoke).not.toHaveBeenCalled()
    const ok = { meetingStartedAt: at, company: 'Northwind Example', topics: ['onboarding approvals'] }
    await expect(liveCoach.sourcesQuery(ok as never)).resolves.toEqual([])
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(invoke).toHaveBeenCalledWith(COACH_SOURCES_IPC.query, ok)
  })

  it('parses meeting context and refuses a malformed reply or a failed link', async () => {
    const empty = { kind: 'empty' as const, newsGap: 'no-cached-news' as const }
    const invoke = vi.fn(async (channel: string) => (channel === LIVE_COACH_IPC.contextLink ? { ok: true } : empty))
    const { liveCoach } = createLiveCoachPreloadApi({ invoke })
    await expect(liveCoach.contextGet()).resolves.toEqual(empty)
    expect(invoke).toHaveBeenCalledWith(LIVE_COACH_IPC.contextGet)
    await expect(
      liveCoach.contextLink({ file: '2026-11-29-northwind-example.md', title: 'Quarterly review' })
    ).resolves.toEqual({ ok: true })
    expect(invoke).toHaveBeenCalledWith(LIVE_COACH_IPC.contextLink, {
      file: '2026-11-29-northwind-example.md',
      title: 'Quarterly review'
    })
    const bad = createLiveCoachPreloadApi({ invoke: vi.fn(async () => ({ kind: 'ready' })) })
    await expect(bad.liveCoach.contextGet()).resolves.toEqual({ kind: 'unavailable' })
    const down = createLiveCoachPreloadApi({
      invoke: vi.fn(async () => {
        throw new Error('bridge')
      })
    })
    await expect(down.liveCoach.contextLink({ file: 'note.md', title: 'Note' })).resolves.toEqual({ ok: false })
  })

  it('pins the shown meeting with no payload and forwards a null link title', async () => {
    const invoke = vi.fn(async () => ({ ok: true }))
    const { liveCoach } = createLiveCoachPreloadApi({ invoke })
    await liveCoach.contextPin()
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(invoke).toHaveBeenCalledWith(LIVE_COACH_IPC.contextPin)
    await expect(liveCoach.contextLink({ file: '2026-11-29-quarterly.md', title: null })).resolves.toEqual({
      ok: true
    })
    expect(invoke).toHaveBeenCalledWith(LIVE_COACH_IPC.contextLink, {
      file: '2026-11-29-quarterly.md',
      title: null
    })
  })
})
