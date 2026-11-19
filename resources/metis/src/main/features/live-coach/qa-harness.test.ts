import { describe, expect, it, vi } from 'vitest'
import type { AuthorizeSender } from '../../ipc/sender-auth'
import { SenderRefusal } from '../../ipc/sender-auth'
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

  it('feeds transcript lines, seeds a fixture and sets the share signal', async () => {
    const h = registered()
    const lines = [{ speaker: 'them', text: 'we lose two days a week', t: 5 }]
    expect(await h.call(QA_CHANNELS.feed, lines)).toEqual({ ok: true })
    expect(await h.call(QA_CHANNELS.seed, { people: [] })).toEqual({ ok: true })
    expect(await h.call(QA_CHANNELS.share, 'sharing')).toEqual({ ok: true })
    expect(h.qa.state()).toEqual({ lines, seeded: true, share: 'sharing' })
  })

  it('rejects malformed input and changes nothing', async () => {
    const h = registered()
    expect(await h.call(QA_CHANNELS.feed, [{ speaker: 'them', text: 1, t: 5 }])).toEqual({ ok: false })
    expect(await h.call(QA_CHANNELS.share, 'maybe')).toEqual({ ok: false })
    expect(h.qa.state()).toEqual({ lines: [], seeded: false, share: 'unknown' })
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
