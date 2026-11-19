import { describe, expect, it, vi } from 'vitest'
import { LIVE_COACH_IPC, type CoachAnalyzeRequest } from '../shared/live-coach/analysis'
import { createLiveCoachPreloadApi } from './live-coach'

const REQUEST: CoachAnalyzeRequest = {
  meetingStartedAt: 1_700_000_000_000,
  lines: [{ speaker: 'them', text: 'the weekly reporting eats two days', t: 1_700_000_005_000 }],
  open: ['pain']
}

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

  it('a rejected invoke is a failed check', async () => {
    const api = createLiveCoachPreloadApi({
      invoke: vi.fn(async () => {
        throw new Error('boom')
      })
    })
    await expect(api.liveCoach.analyze(REQUEST)).resolves.toEqual({ kind: 'failed' })
  })
})
