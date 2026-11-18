import { describe, expect, it, vi } from 'vitest'
import { LIVE_COACH_IPC, type CoachAnalyzeRequest, type CoachAnalyzeResult } from '@shared/live-coach/analysis'
import { registerLiveCoachIpc } from './live-coach-ipc'
import { SenderRefusal, type AuthorizeSender } from './sender-auth'

const REQUEST: CoachAnalyzeRequest = {
  meetingStartedAt: 1_700_000_000_000,
  lines: [{ speaker: 'them', text: 'the weekly reporting eats two days', t: 1_700_000_005_000 }],
  open: ['pain']
}
const OK: CoachAnalyzeResult = { kind: 'ok', output: { checklist: [], captures: [] } }

function harness(
  options: { refuse?: boolean; signedIn?: boolean; allowed?: boolean; off?: boolean; analyze?: () => unknown } = {}
) {
  const handlers = new Map<string, (event: unknown, raw?: unknown) => Promise<unknown>>()
  const surfaces: Array<{ surface: string; requireOwner: boolean; allowedFrames: string }> = []
  const analyze = vi.fn<(request: CoachAnalyzeRequest, signal: AbortSignal) => unknown>(
    options.analyze ?? (async () => OK)
  )
  const authorizeSender = ((_event: unknown, o: { surface: string; requireOwner: boolean; allowedFrames: string }) => {
    surfaces.push(o)
    if (options.refuse) throw new SenderRefusal('wrong-window', o.surface)
    return null
  }) as unknown as AuthorizeSender
  registerLiveCoachIpc({
    ipcMain: { handle: (channel: string, fn: never) => void handlers.set(channel, fn) },
    authorizeSender,
    requireAuth: () => options.signedIn ?? true,
    analyze: analyze as never,
    coachingAllowed: () => options.allowed ?? true,
    coachingOff: () => options.off ?? false
  })
  return {
    analyze,
    surfaces,
    call: (raw: unknown = REQUEST, senderId = 1) =>
      handlers.get(LIVE_COACH_IPC.analyze)!({ sender: { id: senderId } }, raw),
    orgStatus: (senderId = 1) => handlers.get(LIVE_COACH_IPC.orgStatus)!({ sender: { id: senderId } })
  }
}

describe('live coach IPC organisation status', () => {
  it('says coaching is not off when the organisation allows it, behind the main-window top-frame gate', async () => {
    const h = harness()
    await expect(h.orgStatus()).resolves.toEqual({ coachingOff: false })
    expect(h.surfaces).toHaveLength(1)
    expect(h.surfaces[0]).toMatchObject({ requireOwner: false, allowedFrames: 'main-window-top' })
    expect(h.surfaces[0].surface).toBe('live-coach.org-status')
  })

  it('says coaching is off when the organisation turned it off', async () => {
    await expect(harness({ off: true }).orgStatus()).resolves.toEqual({ coachingOff: true })
  })

  it('a refused sender throws before any answer', async () => {
    await expect(harness({ refuse: true, off: true }).orgStatus()).rejects.toBeInstanceOf(SenderRefusal)
  })

  it('does not run the model check or touch it', async () => {
    const h = harness({ off: true })
    await h.orgStatus()
    expect(h.analyze).not.toHaveBeenCalled()
  })
})

describe('live coach IPC', () => {
  it('runs the analysis for a valid request behind the main-window top-frame gate', async () => {
    const h = harness()
    await expect(h.call()).resolves.toEqual(OK)
    expect(h.analyze).toHaveBeenCalledTimes(1)
    expect(h.analyze.mock.calls[0][0]).toEqual(REQUEST)
    expect(h.surfaces).toHaveLength(1)
    expect(h.surfaces[0]).toMatchObject({ requireOwner: false, allowedFrames: 'main-window-top' })
  })

  it('a refused sender throws before the analysis runs', async () => {
    const h = harness({ refuse: true })
    await expect(h.call()).rejects.toBeInstanceOf(SenderRefusal)
    expect(h.analyze).not.toHaveBeenCalled()
  })

  it('answers unavailable when signed out', async () => {
    const h = harness({ signedIn: false })
    await expect(h.call()).resolves.toEqual({ kind: 'unavailable' })
    expect(h.analyze).not.toHaveBeenCalled()
  })

  it('answers unavailable when the organisation has turned coaching off', async () => {
    const h = harness({ allowed: false })
    await expect(h.call()).resolves.toEqual({ kind: 'unavailable' })
    expect(h.analyze).not.toHaveBeenCalled()
  })

  it('answers unavailable for a malformed payload', async () => {
    const h = harness()
    await expect(h.call({ ...REQUEST, extra: true })).resolves.toEqual({ kind: 'unavailable' })
    await expect(h.call('nope')).resolves.toEqual({ kind: 'unavailable' })
    expect(h.analyze).not.toHaveBeenCalled()
  })

  it('answers failed when the analysis throws', async () => {
    const h = harness({
      analyze: async () => {
        throw new Error('boom')
      }
    })
    await expect(h.call()).resolves.toEqual({ kind: 'failed' })
  })

  it('a second request from the same sender aborts the first one', async () => {
    const signals: AbortSignal[] = []
    const h = harness()
    h.analyze.mockImplementation(((_req: unknown, signal: AbortSignal) => {
      signals.push(signal)
      return new Promise(() => {})
    }) as never)
    void h.call()
    await Promise.resolve()
    expect(signals).toHaveLength(1)
    expect(signals[0].aborted).toBe(false)
    void h.call()
    await Promise.resolve()
    expect(signals).toHaveLength(2)
    expect(signals[0].aborted).toBe(true)
    expect(signals[1].aborted).toBe(false)
  })

  it('a request from another sender does not abort the first', async () => {
    const signals: AbortSignal[] = []
    const h = harness()
    h.analyze.mockImplementation(((_req: unknown, signal: AbortSignal) => {
      signals.push(signal)
      return new Promise(() => {})
    }) as never)
    void h.call(REQUEST, 1)
    await Promise.resolve()
    void h.call(REQUEST, 2)
    await Promise.resolve()
    expect(signals).toHaveLength(2)
    expect(signals[0].aborted).toBe(false)
  })
})
