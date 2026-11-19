import { afterEach, describe, expect, it, vi } from 'vitest'
import type { QaBrainFixture } from '@shared/live-coach/qa'
import type { AuthorizeSender } from '../../ipc/sender-auth'
import { SenderRefusal } from '../../ipc/sender-auth'
import { evaluateQuietPolicy, installScreenShareReader, readScreenShareSignal } from '../../quiet-policy'
import { QA_CHANNELS, createQaHarness } from './qa-harness'

function registered(
  options: { refuse?: boolean; signedIn?: boolean; seed?: (fixture: QaBrainFixture) => Promise<boolean> } = {}
) {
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
    requireAuth: () => options.signedIn ?? true,
    seedBrain: options.seed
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

  it('is a live call once lines were fed, and not before or after they are cleared', async () => {
    const h = registered()
    expect(h.qa.callLive?.()).toBe(false)
    await h.call(QA_CHANNELS.feed, [{ speaker: 'them', text: 'hello', t: 5 }])
    expect(h.qa.callLive?.()).toBe(true)
    await h.call(QA_CHANNELS.feed, [])
    expect(h.qa.callLive?.()).toBe(false)
  })

  describe('brain seeding', () => {
    it('is a live-coach-qa channel that requires the owner on the main-window top frame', async () => {
      const seed = vi.fn(async () => true)
      const h = registered({ seed })
      expect(QA_CHANNELS.seedBrain).toBe('live-coach-qa:seed-brain')
      expect([...h.handlers.keys()]).toContain(QA_CHANNELS.seedBrain)
      await h.call(QA_CHANNELS.seedBrain, 'acme-account')
      expect(h.surfaces.at(-1)).toEqual(
        expect.objectContaining({ requireOwner: true, allowedFrames: 'main-window-top' })
      )
    })

    it('writes the named fixture through the seeder it was given and says so', async () => {
      const seed = vi.fn(async () => true)
      const h = registered({ seed })
      expect(await h.call(QA_CHANNELS.seedBrain, 'acme-account-confidential')).toEqual({ ok: true })
      expect(seed).toHaveBeenCalledWith('acme-account-confidential')
    })

    it('says no when the seeder fails, and when there is no seeder', async () => {
      expect(await registered({ seed: async () => false }).call(QA_CHANNELS.seedBrain, 'acme-account')).toEqual({
        ok: false
      })
      expect(await registered().call(QA_CHANNELS.seedBrain, 'acme-account')).toEqual({ ok: false })
    })

    it('rejects an unknown fixture and never calls the seeder', async () => {
      const seed = vi.fn(async () => true)
      const h = registered({ seed })
      expect(await h.call(QA_CHANNELS.seedBrain, 'other-account')).toEqual({ ok: false })
      expect(await h.call(QA_CHANNELS.seedBrain, undefined)).toEqual({ ok: false })
      expect(seed).not.toHaveBeenCalled()
    })

    it('a sender that is not the owner is refused and nothing is seeded', () => {
      const seed = vi.fn(async () => true)
      const h = registered({ refuse: true, seed })
      expect(() => h.call(QA_CHANNELS.seedBrain, 'acme-account')).toThrow(SenderRefusal)
      expect(seed).not.toHaveBeenCalled()
    })

    it('does nothing when signed out', async () => {
      const seed = vi.fn(async () => true)
      const h = registered({ signedIn: false, seed })
      expect(await h.call(QA_CHANNELS.seedBrain, 'acme-account')).toEqual({ ok: false })
      expect(seed).not.toHaveBeenCalled()
    })

    it('stands in a calendar with the account meeting only after a seed worked', async () => {
      const h = registered({ seed: async () => true })
      expect(h.qa.calendar()).toBeNull()
      await h.call(QA_CHANNELS.seedBrain, 'acme-account')
      expect(h.qa.calendar()?.[0]?.subject ?? '').toMatch(/Acme/)
      const failed = registered({ seed: async () => false })
      await failed.call(QA_CHANNELS.seedBrain, 'acme-account')
      expect(failed.qa.calendar()).toBeNull()
    })

    it('keeps the stood-in meeting the same one across reads and later seeds, so the T-10 timer fires once', async () => {
      const h = registered({ seed: async () => true })
      await h.call(QA_CHANNELS.seedBrain, 'acme-account')
      const first = h.qa.calendar()?.[0]?.startMs
      await new Promise((resolve) => setTimeout(resolve, 5))
      await h.call(QA_CHANNELS.seedBrain, 'acme-account-confidential')
      expect(first).toBeTypeOf('number')
      expect(h.qa.calendar()?.[0]?.startMs).toBe(first)
    })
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
