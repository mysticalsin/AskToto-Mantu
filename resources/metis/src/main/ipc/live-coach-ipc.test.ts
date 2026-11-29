import { describe, expect, it, vi } from 'vitest'
import {
  COACH_DIGEST_MAX_CHARS,
  LIVE_COACH_IPC,
  type CoachAnalyzeRequest,
  type CoachAnalyzeResult
} from '@shared/live-coach/analysis'
import type { BriefResult } from '@shared/live-coach/brief'
import type { BriefService } from '../features/live-coach/brief-service'
import { meetingKeyOf, type ConsentState } from '@shared/live-coach/consent'
import { COACH_SOURCES_IPC } from '@shared/live-coach/sources'
import { registerLiveCoachIpc } from './live-coach-ipc'
import { SenderRefusal, type AuthorizeSender } from './sender-auth'

const REQUEST: CoachAnalyzeRequest = {
  meetingStartedAt: 1_700_000_000_000,
  lines: [{ speaker: 'them', text: 'the weekly reporting eats two days', t: 1_700_000_005_000 }],
  open: ['pain']
}
const OK: CoachAnalyzeResult = { kind: 'ok', output: { checklist: [], captures: [] } }

function harness(
  options: {
    refuse?: boolean
    signedIn?: boolean
    allowed?: boolean
    off?: boolean
    analyze?: () => unknown
    consent?: ConsentState
    inProgress?: boolean
    ready?: boolean | 'throws'
  } = {}
) {
  const handlers = new Map<string, (event: unknown, raw?: unknown) => Promise<unknown>>()
  const decisions = new Map<string, ConsentState>()
  const consent = {
    get: vi.fn(async (key: string): Promise<ConsentState> => decisions.get(key) ?? options.consent ?? 'accepted'),
    set: vi.fn(async (key: string, state: 'accepted' | 'refused') => {
      decisions.set(key, state)
      return true
    })
  }
  const surfaces: Array<{ surface: string; requireOwner: boolean; allowedFrames: string }> = []
  const brief = {
    get: vi.fn(async (): Promise<BriefResult> => ({ kind: 'empty' })),
    refresh: vi.fn(async (): Promise<BriefResult> => ({ kind: 'empty' })),
    inProgress: vi.fn(async (_meetingKey: string) => options.inProgress ?? false)
  }
  const session = { signedIn: options.signedIn ?? true, allowed: options.allowed ?? true }
  const analyze = vi.fn<(request: CoachAnalyzeRequest, signal: AbortSignal) => unknown>(
    options.analyze ?? (async () => OK)
  )
  const authorizeSender = ((_event: unknown, o: { surface: string; requireOwner: boolean; allowedFrames: string }) => {
    surfaces.push(o)
    if (options.refuse) throw new SenderRefusal('wrong-window', o.surface)
    return null
  }) as unknown as AuthorizeSender
  const modelReady = vi.fn((): boolean => {
    if (options.ready === 'throws') throw new Error('boom')
    return options.ready ?? false
  })
  registerLiveCoachIpc({
    ipcMain: { handle: (channel: string, fn: never) => void handlers.set(channel, fn) },
    authorizeSender,
    requireAuth: () => session.signedIn,
    analyze: analyze as never,
    coachingAllowed: () => session.allowed,
    coachingOff: () => options.off ?? false,
    modelReady,
    consent,
    brief
  })
  return {
    analyze,
    consent,
    brief,
    surfaces,
    modelReady,
    channels: () => [...handlers.keys()],
    askModelReady: async () => handlers.get('live-coach:model-ready')?.({ sender: { id: 1 } }),
    briefGet: (raw: unknown = {}) => handlers.get(LIVE_COACH_IPC.briefGet)!({ sender: { id: 1 } }, raw),
    briefRefresh: (raw: unknown = {}) => handlers.get(LIVE_COACH_IPC.briefRefresh)!({ sender: { id: 1 } }, raw),
    briefInProgress: (raw: unknown) => handlers.get(LIVE_COACH_IPC.briefInProgress)!({ sender: { id: 1 } }, raw),
    consentGet: (raw: unknown) => handlers.get(LIVE_COACH_IPC.consentGet)!({ sender: { id: 1 } }, raw),
    consentSet: (raw: unknown) => handlers.get(LIVE_COACH_IPC.consentSet)!({ sender: { id: 1 } }, raw),
    session,
    call: (
      raw: unknown = REQUEST,
      sender:
        | number
        | {
            id: number
            once?(event: string, fn: () => void): void
            removeListener?(event: string, fn: () => void): void
            isDestroyed?(): boolean
          } = 1
    ) =>
      handlers.get(LIVE_COACH_IPC.analyze)!({
        sender: typeof sender === 'number' ? { id: sender } : sender
      }, raw),
    orgStatus: (senderId = 1) => handlers.get(LIVE_COACH_IPC.orgStatus)!({ sender: { id: senderId } })
  }
}

describe('live coach IPC consent', () => {
  const KEY = meetingKeyOf(REQUEST.meetingStartedAt)

  it('analyze answers unavailable while no consent is recorded, and never runs the model check', async () => {
    const h = harness({ consent: 'unset' })
    await expect(h.call()).resolves.toEqual({ kind: 'unavailable' })
    expect(h.consent.get).toHaveBeenCalledWith(KEY)
    expect(h.analyze).not.toHaveBeenCalled()
  })

  it('analyze answers unavailable after a refusal', async () => {
    const h = harness({ consent: 'refused' })
    await expect(h.call()).resolves.toEqual({ kind: 'unavailable' })
    expect(h.analyze).not.toHaveBeenCalled()
  })

  it('analyze does not read consent when the organisation switch already says no', async () => {
    const h = harness({ allowed: false })
    await h.call()
    expect(h.consent.get).not.toHaveBeenCalled()
  })

  it('analyze runs once the meeting has an accepted decision', async () => {
    const h = harness({ consent: 'unset' })
    await h.consentSet({ meetingKey: KEY, state: 'accepted' })
    await expect(h.call()).resolves.toEqual(OK)
  })

  it('consent get and set require the owner on the main-window top frame', async () => {
    const h = harness()
    await h.consentGet({ meetingKey: KEY })
    await h.consentSet({ meetingKey: KEY, state: 'refused' })
    expect(h.surfaces.map((s) => s.surface)).toEqual(['live-coach.consent-get', 'live-coach.consent-set'])
    for (const s of h.surfaces) expect(s).toMatchObject({ requireOwner: true, allowedFrames: 'main-window-top' })
  })

  it('a consentSet from a sender that is not the owner is refused and changes nothing', async () => {
    const h = harness({ refuse: true, consent: 'unset' })
    await expect(h.consentSet({ meetingKey: KEY, state: 'accepted' })).rejects.toBeInstanceOf(SenderRefusal)
    expect(h.consent.set).not.toHaveBeenCalled()
    await expect(h.consent.get(KEY)).resolves.toBe('unset')
  })

  it('analyze passes the pre-call notes through once consent is recorded, and refuses notes over the cap', async () => {
    const h = harness()
    const notes = 'Company: Acme Corp\nYou promised: Send the pricing proposal'
    await expect(h.call({ ...REQUEST, brief: notes })).resolves.toEqual(OK)
    expect(h.analyze.mock.calls[0][0]).toEqual({ ...REQUEST, brief: notes })
    h.analyze.mockClear()
    await expect(h.call({ ...REQUEST, brief: 'x'.repeat(COACH_DIGEST_MAX_CHARS + 1) })).resolves.toEqual({
      kind: 'unavailable'
    })
    expect(h.analyze).not.toHaveBeenCalled()
  })

  it('analyze never forwards notes without a recorded yes', async () => {
    const h = harness({ consent: 'unset' })
    await expect(h.call({ ...REQUEST, brief: 'Company: Acme Corp' })).resolves.toEqual({ kind: 'unavailable' })
    expect(h.analyze).not.toHaveBeenCalled()
  })

  it('a forged analyze call from a sender that is not the owner is refused before consent is read', async () => {
    const h = harness({ refuse: true })
    await expect(h.call()).rejects.toBeInstanceOf(SenderRefusal)
    expect(h.consent.get).not.toHaveBeenCalled()
    expect(h.analyze).not.toHaveBeenCalled()
  })

  it('consentSet stores the answer and replies with what is stored', async () => {
    const h = harness({ consent: 'unset' })
    await expect(h.consentSet({ meetingKey: KEY, state: 'refused' })).resolves.toEqual({ state: 'refused' })
    expect(h.consent.set).toHaveBeenCalledWith(KEY, 'refused')
    await expect(h.consentGet({ meetingKey: KEY })).resolves.toEqual({ state: 'refused' })
  })

  it('consentSet answers unset for a malformed payload, when signed out, or when the organisation says no', async () => {
    for (const other of [harness({ signedIn: false }), harness({ allowed: false })]) {
      await expect(other.consentSet({ meetingKey: KEY, state: 'accepted' })).resolves.toEqual({ state: 'unset' })
      expect(other.consent.set).not.toHaveBeenCalled()
    }
    const h = harness()
    await expect(h.consentSet({ meetingKey: KEY, state: 'unset' })).resolves.toEqual({ state: 'unset' })
    await expect(h.consentSet({ meetingKey: 'x', state: 'accepted' })).resolves.toEqual({ state: 'unset' })
    expect(h.consent.set).not.toHaveBeenCalled()
  })

  it('consentSet answers unset when the store could not write', async () => {
    const h = harness()
    h.consent.set.mockResolvedValue(false)
    await expect(h.consentSet({ meetingKey: KEY, state: 'accepted' })).resolves.toEqual({ state: 'unset' })
  })

  it('consentGet answers unset for a malformed payload or when signed out', async () => {
    await expect(harness().consentGet({ meetingKey: 5 })).resolves.toEqual({ state: 'unset' })
    await expect(harness({ signedIn: false }).consentGet({ meetingKey: KEY })).resolves.toEqual({ state: 'unset' })
  })
})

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
    expect(h.surfaces[0]).toMatchObject({ requireOwner: true, allowedFrames: 'main-window-top' })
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

  it('returns unavailable when sign-out happens during the consent read, and does not analyze', async () => {
    let release: (state: ConsentState) => void = () => {}
    const h = harness()
    h.consent.get.mockImplementation(
      () =>
        new Promise<ConsentState>((resolve) => {
          release = resolve
        })
    )
    const pending = h.call()
    await Promise.resolve()
    expect(h.analyze).not.toHaveBeenCalled()
    h.session.signedIn = false
    release('accepted')
    await expect(pending).resolves.toEqual({ kind: 'unavailable' })
    expect(h.analyze).not.toHaveBeenCalled()
  })

  it('returns unavailable when coaching is switched off during the consent read, and does not analyze', async () => {
    let release: (state: ConsentState) => void = () => {}
    const h = harness()
    h.consent.get.mockImplementation(
      () =>
        new Promise<ConsentState>((resolve) => {
          release = resolve
        })
    )
    const pending = h.call()
    await Promise.resolve()
    h.session.allowed = false
    release('accepted')
    await expect(pending).resolves.toEqual({ kind: 'unavailable' })
    expect(h.analyze).not.toHaveBeenCalled()
  })

  it('aborts a destroyed sender and removes its in-flight check', async () => {
    const calls: AbortController[] = []
    const realAbort = AbortController.prototype.abort
    AbortController.prototype.abort = function (this: AbortController, reason?: unknown): void {
      calls.push(this)
      realAbort.call(this, reason)
    }
    const resolvers: Array<(value: CoachAnalyzeResult) => void> = []
    const signals: AbortSignal[] = []
    const listeners: Array<() => void> = []
    const sender = {
      id: 4,
      once(_event: string, fn: () => void) {
        listeners.push(fn)
      }
    }
    try {
      const h = harness({
        analyze: ((_req: unknown, signal: AbortSignal) => {
          signals.push(signal)
          return new Promise<CoachAnalyzeResult>((resolve) => {
            resolvers.push(resolve)
          })
        }) as never
      })
      const first = h.call(REQUEST, sender)
      await Promise.resolve()
      expect(listeners).toHaveLength(1)
      expect(signals).toHaveLength(1)
      listeners[0]!()
      expect(signals[0]!.aborted).toBe(true)
      expect(calls).toHaveLength(1)
      const second = h.call(REQUEST, { id: 4, once() {} })
      await Promise.resolve()
      expect(signals).toHaveLength(2)
      expect(calls).toHaveLength(1)
      expect(signals[1]!.aborted).toBe(false)
      for (const resolve of resolvers) resolve(OK)
      await expect(first).resolves.toEqual({ kind: 'unavailable' })
      await expect(second).resolves.toEqual(OK)
    } finally {
      AbortController.prototype.abort = realAbort
    }
  })

  it('does not read consent when the sender is already destroyed', async () => {
    const sender = {
      id: 15,
      isDestroyed: () => true,
      once() {}
    }
    const h = harness()
    await expect(h.call(REQUEST, sender)).resolves.toEqual({ kind: 'unavailable' })
    expect(h.consent.get).not.toHaveBeenCalled()
    expect(h.analyze).not.toHaveBeenCalled()
  })

  it('does not analyze when the sender is destroyed during the consent read', async () => {
    let release: (state: ConsentState) => void = () => {}
    const listeners: Array<() => void> = []
    const sender = {
      id: 8,
      once(_event: string, fn: () => void) {
        listeners.push(fn)
      }
    }
    const h = harness()
    h.consent.get.mockImplementation(
      () =>
        new Promise<ConsentState>((resolve) => {
          release = resolve
        })
    )
    const pending = h.call(REQUEST, sender)
    await Promise.resolve()
    expect(listeners).toHaveLength(1)
    listeners[0]!()
    release('accepted')
    await expect(pending).resolves.toEqual({ kind: 'unavailable' })
    expect(h.analyze).not.toHaveBeenCalled()
  })

  it('returns unavailable when sign-out happens during analyze, and does not return the model result', async () => {
    let release: (value: CoachAnalyzeResult) => void = () => {}
    const h = harness({
      analyze: () =>
        new Promise<CoachAnalyzeResult>((resolve) => {
          release = resolve
        })
    })
    const pending = h.call()
    await Promise.resolve()
    expect(h.analyze).toHaveBeenCalledTimes(1)
    h.session.signedIn = false
    release(OK)
    await expect(pending).resolves.toEqual({ kind: 'unavailable' })
  })

  it('returns unavailable when coaching is switched off during analyze', async () => {
    let release: (value: CoachAnalyzeResult) => void = () => {}
    const h = harness({
      analyze: () =>
        new Promise<CoachAnalyzeResult>((resolve) => {
          release = resolve
        })
    })
    const pending = h.call()
    await Promise.resolve()
    h.session.allowed = false
    release(OK)
    await expect(pending).resolves.toEqual({ kind: 'unavailable' })
  })

  it('returns unavailable when analyze rejects after the sender is destroyed', async () => {
    let rejectAnalyze: (error: Error) => void = () => {}
    const listeners: Array<() => void> = []
    const sender = {
      id: 6,
      once(_event: string, fn: () => void) {
        listeners.push(fn)
      }
    }
    const h = harness({
      analyze: () =>
        new Promise<CoachAnalyzeResult>((_resolve, reject) => {
          rejectAnalyze = reject
        })
    })
    const pending = h.call(REQUEST, sender)
    await Promise.resolve()
    expect(listeners).toHaveLength(1)
    listeners[0]!()
    rejectAnalyze(new Error('aborted'))
    await expect(pending).resolves.toEqual({ kind: 'unavailable' })
  })

  it('returns unavailable when the sender is destroyed during consent even if the event already happened', async () => {
    let release: (state: ConsentState) => void = () => {}
    const sender = {
      id: 12,
      destroyed: false,
      isDestroyed() {
        return this.destroyed
      },
      once() {}
    }
    const h = harness()
    h.consent.get.mockImplementation(
      () =>
        new Promise<ConsentState>((resolve) => {
          release = resolve
        })
    )
    const pending = h.call(REQUEST, sender)
    await Promise.resolve()
    sender.destroyed = true
    release('accepted')
    await expect(pending).resolves.toEqual({ kind: 'unavailable' })
    expect(h.analyze).not.toHaveBeenCalled()
  })

  it('still returns the analysis when dropping the destroy listener throws', async () => {
    const sender = {
      id: 11,
      once() {},
      removeListener() {
        throw new Error('gone')
      }
    }
    const h = harness()
    await expect(h.call(REQUEST, sender)).resolves.toEqual(OK)
  })
})

describe('live coach IPC pre-call brief', () => {
  const READY: BriefResult = { kind: 'unavailable' }

  it('both brief channels require the owner on the main-window top frame', async () => {
    const h = harness()
    await h.briefGet()
    await h.briefRefresh()
    expect(h.surfaces.map((s) => s.surface)).toEqual(['live-coach.brief-get', 'live-coach.brief-refresh'])
    for (const s of h.surfaces) expect(s).toMatchObject({ requireOwner: true, allowedFrames: 'main-window-top' })
  })

  it('a sender that is not the owner is refused and the brief is never built', async () => {
    const h = harness({ refuse: true })
    await expect(h.briefGet()).rejects.toBeInstanceOf(SenderRefusal)
    await expect(h.briefRefresh()).rejects.toBeInstanceOf(SenderRefusal)
    expect(h.brief.get).not.toHaveBeenCalled()
    expect(h.brief.refresh).not.toHaveBeenCalled()
  })

  it('a signed-out session gets unavailable and the brief is never built', async () => {
    const h = harness({ signedIn: false })
    await expect(h.briefGet()).resolves.toEqual({ kind: 'unavailable' })
    await expect(h.briefRefresh()).resolves.toEqual({ kind: 'unavailable' })
    expect(h.brief.get).not.toHaveBeenCalled()
    expect(h.brief.refresh).not.toHaveBeenCalled()
  })

  it('answers with what the service built, and passes the meeting key on', async () => {
    const h = harness()
    await expect(h.briefGet({ meetingKey: '1700000600000' })).resolves.toEqual({ kind: 'empty' })
    expect(h.brief.get).toHaveBeenCalledWith('1700000600000')
    await h.briefRefresh()
    expect(h.brief.refresh).toHaveBeenCalledWith(undefined)
  })

  it('answers unavailable for a malformed payload', async () => {
    const h = harness()
    await expect(h.briefGet({ meetingKey: 'x' })).resolves.toEqual({ kind: 'unavailable' })
    await expect(h.briefGet({ meetingKey: '1', extra: true })).resolves.toEqual({ kind: 'unavailable' })
    expect(h.brief.get).not.toHaveBeenCalled()
  })

  it('answers unavailable when the service throws', async () => {
    const h = harness()
    h.brief.get.mockRejectedValueOnce(new Error('boom'))
    await expect(h.briefGet()).resolves.toEqual(READY)
  })
})

describe('live coach IPC model ready', () => {
  it('registers the model-ready channel, and it requires the owner on the main-window top frame', async () => {
    const h = harness({ ready: true })
    expect(h.channels()).toContain('live-coach:model-ready')
    await h.askModelReady()
    expect(h.surfaces.map((s) => s.surface)).toEqual(['live-coach.model-ready'])
    expect(h.surfaces[0]).toMatchObject({ requireOwner: true, allowedFrames: 'main-window-top' })
  })

  it('refuses a sender that is not the owner and asks nothing', async () => {
    const h = harness({ refuse: true, ready: true })
    expect(h.channels()).toContain('live-coach:model-ready')
    await expect(h.askModelReady()).rejects.toBeInstanceOf(SenderRefusal)
    expect(h.modelReady).not.toHaveBeenCalled()
  })

  it('answers what main decides', async () => {
    await expect(harness({ ready: true }).askModelReady()).resolves.toEqual({ ready: true })
    await expect(harness({ ready: false }).askModelReady()).resolves.toEqual({ ready: false })
  })

  it('answers no while signed out or when the organisation switched coaching off, without asking', async () => {
    const out = harness({ signedIn: false, ready: true })
    await expect(out.askModelReady()).resolves.toEqual({ ready: false })
    const off = harness({ allowed: false, ready: true })
    await expect(off.askModelReady()).resolves.toEqual({ ready: false })
    expect(out.modelReady).not.toHaveBeenCalled()
    expect(off.modelReady).not.toHaveBeenCalled()
  })

  it('answers no when the check throws', async () => {
    await expect(harness({ ready: 'throws' }).askModelReady()).resolves.toEqual({ ready: false })
  })
})

describe('live coach IPC brief in progress', () => {
  const KEY = '1700000600000'

  it('requires the owner on the main-window top frame', async () => {
    const h = harness()
    await h.briefInProgress({ meetingKey: KEY })
    expect(h.surfaces.map((s) => s.surface)).toEqual(['live-coach.brief-in-progress'])
    expect(h.surfaces[0]).toMatchObject({ requireOwner: true, allowedFrames: 'main-window-top' })
  })

  it('refuses a sender that is not the owner and asks the service nothing', async () => {
    const h = harness({ refuse: true })
    await expect(h.briefInProgress({ meetingKey: KEY })).rejects.toBeInstanceOf(SenderRefusal)
    expect(h.brief.inProgress).not.toHaveBeenCalled()
  })

  it('answers no while signed out, without asking the service', async () => {
    const h = harness({ signedIn: false, inProgress: true })
    await expect(h.briefInProgress({ meetingKey: KEY })).resolves.toEqual({ inProgress: false, plannedEndMs: null })
    expect(h.brief.inProgress).not.toHaveBeenCalled()
  })

  it('answers no for a malformed payload', async () => {
    const h = harness({ inProgress: true })
    for (const raw of [undefined, {}, { meetingKey: 'x' }, { meetingKey: KEY, extra: 1 }, 'nope'])
      await expect(h.briefInProgress(raw)).resolves.toEqual({ inProgress: false, plannedEndMs: null })
    expect(h.brief.inProgress).not.toHaveBeenCalled()
  })

  it('passes the key on and answers what the service says', async () => {
    const yes = harness({ inProgress: true })
    await expect(yes.briefInProgress({ meetingKey: KEY })).resolves.toEqual({ inProgress: true, plannedEndMs: null })
    expect(yes.brief.inProgress).toHaveBeenCalledWith(KEY)
    await expect(harness({ inProgress: false }).briefInProgress({ meetingKey: KEY })).resolves.toEqual({
      inProgress: false,
      plannedEndMs: null
    })
  })

  it('answers no when the service throws', async () => {
    const h = harness()
    h.brief.inProgress.mockRejectedValueOnce(new Error('boom'))
    await expect(h.briefInProgress({ meetingKey: KEY })).resolves.toEqual({ inProgress: false, plannedEndMs: null })
  })

  it('returns the calendar end from inProgressInfo, and null when that says there is none', async () => {
    const endMs = 1_700_000_600_000
    const yes = harness({ inProgress: true })
    const yesInfo = vi.fn(async () => ({ inProgress: true, plannedEndMs: endMs }))
    ;(yes.brief as BriefService).inProgressInfo = yesInfo
    await expect(yes.briefInProgress({ meetingKey: KEY })).resolves.toEqual({ inProgress: true, plannedEndMs: endMs })
    expect(yesInfo).toHaveBeenCalledWith(KEY)
    const none = harness()
    const noneInfo = vi.fn(async () => ({ inProgress: false, plannedEndMs: null }))
    ;(none.brief as BriefService).inProgressInfo = noneInfo
    await expect(none.briefInProgress({ meetingKey: KEY })).resolves.toEqual({ inProgress: false, plannedEndMs: null })
    const thrown = harness({ inProgress: true })
    ;(thrown.brief as BriefService).inProgressInfo = vi.fn(async () => {
      throw new Error('boom')
    })
    await expect(thrown.briefInProgress({ meetingKey: KEY })).resolves.toEqual({
      inProgress: false,
      plannedEndMs: null
    })
  })
})

describe('live coach sources query', () => {
  it('a legacy free-string payload returns no tips and never reaches sources.query', async () => {
    const handlers = new Map<string, (event: unknown, raw?: unknown) => Promise<unknown>>()
    const sourcesQuery = vi.fn(async () => [
      { kind: 'reference' as const, sourceId: 'spotlight-ref', title: 'Acme', why: 'x' }
    ])
    registerLiveCoachIpc({
      ipcMain: { handle: (channel: string, fn: never) => void handlers.set(channel, fn) },
      authorizeSender: (() => null) as unknown as AuthorizeSender,
      requireAuth: () => true,
      analyze: (async () => ({ kind: 'unavailable' })) as never,
      coachingAllowed: () => true,
      coachingOff: () => false,
      modelReady: () => false,
      consent: { get: async () => 'accepted' as const, set: async () => true },
      brief: {
        get: async () => ({ kind: 'empty' }),
        refresh: async () => ({ kind: 'empty' }),
        inProgress: async () => false
      } as never,
      sources: { list: async () => [], query: sourcesQuery }
    })
    const result = await handlers.get(COACH_SOURCES_IPC.query)!({ sender: { id: 1 } }, {
      meetingStartedAt: REQUEST.meetingStartedAt,
      query: 'the zebra quartet ships on the ninth of fog'
    })
    expect(result).toEqual({ tips: [] })
    expect(sourcesQuery).not.toHaveBeenCalled()
  })
})
