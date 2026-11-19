import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AuthorizeSender } from '../../ipc/sender-auth'
import { SenderRefusal } from '../../ipc/sender-auth'
import { evaluateQuietPolicy, installScreenShareReader, readScreenShareSignal } from '../../quiet-policy'
import { QA_CHANNELS, createQaHarness } from './qa-harness'

function registered(options: { refuse?: boolean; signedIn?: boolean } = {}) {
  const handlers = new Map<string, (event: unknown, raw?: unknown) => unknown>()
  const surfaces: Array<{ requireOwner: boolean; allowedFrames: string }> = []
  const authorizeSender = ((_event: unknown, o: { surface: string; requireOwner: boolean; allowedFrames: string }) => {
    surfaces.push(o)
    if (options.refuse) throw new SenderRefusal('wrong-window', o.surface)
    return null
  }) as unknown as AuthorizeSender
  const qa = createQaHarness()
  qa.register({
    ipcMain: { handle: vi.fn((channel: string, fn: never) => void handlers.set(channel, fn)) },
    authorizeSender,
    requireAuth: () => options.signedIn ?? true
  })
  return { qa, handlers, surfaces, call: (channel: string, raw?: unknown) => handlers.get(channel)!({}, raw) }
}

afterEach(() => installScreenShareReader(null))

describe('QA harness', () => {
  it('registers only live-coach-qa channels, each requiring the owner on the main-window top frame', async () => {
    const h = registered()
    expect([...h.handlers.keys()].every((c) => c.startsWith('live-coach-qa:'))).toBe(true)
    expect(h.handlers.size).toBe(Object.keys(QA_CHANNELS).length)
    for (const channel of h.handlers.keys()) await h.call(channel, undefined)
    expect(h.surfaces).toHaveLength(h.handlers.size)
    for (const s of h.surfaces)
      expect(s).toEqual(expect.objectContaining({ requireOwner: true, allowedFrames: 'main-window-top' }))
  })

  it('feeds transcript lines and sets the share signal', async () => {
    const h = registered()
    const lines = [{ speaker: 'them', text: 'we lose two days a week', t: 5 }]
    expect(await h.call(QA_CHANNELS.feed, lines)).toEqual({ ok: true })
    expect(await h.call(QA_CHANNELS.share, 'sharing')).toEqual({ ok: true })
    expect(h.qa.state()).toEqual({ lines, share: 'sharing' })
  })

  it('has no brain seeding channel: seeding is deferred to the brief round, so nothing claims it', () => {
    const h = registered()
    expect(Object.keys(QA_CHANNELS)).not.toContain('seed')
    expect([...h.handlers.keys()]).not.toContain('live-coach-qa:seed')
    expect(h.qa).not.toHaveProperty('seedBrain')
    expect(h.qa.state()).not.toHaveProperty('seeded')
  })

  it('answers the preload probe with a yes for the owner, and refuses anyone else', async () => {
    expect(await registered().call(QA_CHANNELS.enabled)).toEqual({ ok: true })
    expect(await registered({ signedIn: false }).call(QA_CHANNELS.enabled)).toEqual({ ok: false })
    expect(() => registered({ refuse: true }).call(QA_CHANNELS.enabled)).toThrow(SenderRefusal)
  })

  it('the share signal reaches the share-signal stub the quiet policy reads, and unknown puts the stub back', async () => {
    const h = registered()
    const cue = (): string =>
      evaluateQuietPolicy({
        quietMode: 'calls-and-screen-sharing',
        inCall: false,
        screenShare: readScreenShareSignal(),
        focus: { voice: 'unknown', text: 'unknown' }
      }).coachCue
    expect(readScreenShareSignal()).toEqual({ available: false, state: 'unknown' })
    expect(cue()).toBe('allow')
    await h.call(QA_CHANNELS.share, 'sharing')
    expect(readScreenShareSignal()).toEqual({ available: true, state: 'sharing' })
    expect(cue()).toBe('defer')
    await h.call(QA_CHANNELS.share, 'none')
    expect(readScreenShareSignal()).toEqual({ available: true, state: 'not-sharing' })
    expect(cue()).toBe('allow')
    await h.call(QA_CHANNELS.share, 'sharing')
    await h.call(QA_CHANNELS.share, 'unknown')
    expect(readScreenShareSignal()).toEqual({ available: false, state: 'unknown' })
  })

  it('rejects malformed input and changes nothing', async () => {
    const h = registered()
    expect(await h.call(QA_CHANNELS.feed, [{ speaker: 'them', text: 1, t: 5 }])).toEqual({ ok: false })
    expect(await h.call(QA_CHANNELS.share, 'maybe')).toEqual({ ok: false })
    expect(h.qa.state()).toEqual({ lines: [], share: 'unknown' })
  })

  it('a sender that is not the owner is refused and changes nothing', () => {
    const h = registered({ refuse: true })
    expect(() => h.call(QA_CHANNELS.share, 'sharing')).toThrow(SenderRefusal)
    expect(h.qa.state().share).toBe('unknown')
  })

  it('does nothing when signed out', async () => {
    const h = registered({ signedIn: false })
    expect(await h.call(QA_CHANNELS.share, 'sharing')).toEqual({ ok: false })
    expect(h.qa.state().share).toBe('unknown')
  })
})
