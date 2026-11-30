import { describe, expect, it, vi } from 'vitest'
import { LIVE_COACH_IPC } from '@shared/live-coach/analysis'
import { registerLiveCoachIpc } from './live-coach-ipc'
import { SenderRefusal, type AuthorizeSender } from './sender-auth'

const ready = {
  kind: 'ready' as const,
  company: 'Northwind Example',
  accountId: 'northwind-example',
  people: [],
  deals: [],
  meetings: [],
  wins: [],
  news: [],
  newsGap: 'no-cached-news' as const
}

function harness(options: { refuse?: boolean; signedIn?: boolean; allowed?: boolean } = {}) {
  const handlers = new Map<string, (event: unknown, raw?: unknown) => Promise<unknown>>()
  const context = {
    get: vi.fn(async () => ready),
    link: vi.fn(async () => true),
    pin: vi.fn(),
    reset: vi.fn()
  }
  const authorizeSender = ((_event: unknown, _opts: unknown) => {
    if (options.refuse) throw new SenderRefusal('wrong-window', 'live-coach.context-get')
  }) as unknown as AuthorizeSender
  registerLiveCoachIpc({
    ipcMain: { handle: vi.fn((channel: string, fn: never) => void handlers.set(channel, fn)) },
    authorizeSender,
    requireAuth: () => options.signedIn ?? true,
    analyze: vi.fn(),
    modelReady: () => false,
    coachingAllowed: () => options.allowed ?? true,
    coachingOff: () => false,
    consent: { get: vi.fn(async () => 'unset' as const), set: vi.fn(async () => false) },
    brief: { get: vi.fn(), refresh: vi.fn(), inProgress: vi.fn(async () => false) },
    context
  })
  return {
    context,
    get: () => handlers.get(LIVE_COACH_IPC.contextGet)!({ sender: { id: 1 } }),
    link: (raw: unknown) => handlers.get(LIVE_COACH_IPC.contextLink)!({ sender: { id: 1 } }, raw),
    pin: () => handlers.get(LIVE_COACH_IPC.contextPin)!({ sender: { id: 1 } })
  }
}

describe('live coach context IPC', () => {
  it('returns the parsed context for the signed-in owner and refuses anyone else', async () => {
    const h = harness()
    await expect(h.get()).resolves.toMatchObject({ kind: 'ready', company: 'Northwind Example' })
    await expect(harness({ refuse: true }).get()).rejects.toBeInstanceOf(SenderRefusal)
    await expect(harness({ signedIn: false }).get()).resolves.toEqual({ kind: 'unavailable' })
    await expect(harness({ allowed: false }).get()).resolves.toEqual({ kind: 'unavailable' })
  })

  it('drops a context the schema does not recognise', async () => {
    const h = harness()
    h.context.get.mockResolvedValueOnce({ kind: 'ready', company: 'X' } as never)
    await expect(h.get()).resolves.toEqual({ kind: 'unavailable' })
  })

  it('links a meeting basename and refuses a path, a blank and a signed-out caller', async () => {
    const h = harness()
    const request = { file: '2026-11-29-northwind-example.md', title: 'Northwind Example quarterly review' }
    await expect(h.link(request)).resolves.toEqual({ ok: true })
    expect(h.context.link).toHaveBeenCalledWith(request)
    await expect(h.link({ file: '2026-11-29-northwind-example.md' })).resolves.toEqual({ ok: false })
    expect(h.context.link).toHaveBeenCalledTimes(1)
    await expect(h.link({ file: '../note.md', title: 'Northwind Example quarterly review' })).resolves.toEqual({
      ok: false
    })
    await expect(
      h.link({ file: 'C:\\Meetings\\note.md', title: 'Northwind Example quarterly review' })
    ).resolves.toEqual({ ok: false })
    await expect(h.link({})).resolves.toEqual({ ok: false })
    await expect(harness({ signedIn: false }).link({ file: 'note.md', title: 'Note' })).resolves.toEqual({ ok: false })
  })

  it('accepts a null title and passes it to the writer', async () => {
    const h = harness()
    const request = { file: '2026-11-29-northwind-example.md', title: null }
    await expect(h.link(request)).resolves.toEqual({ ok: true })
    expect(h.context.link).toHaveBeenCalledWith(request)
  })

  it('pins with no payload for the owner and refuses anyone else', async () => {
    const h = harness()
    await expect(h.pin()).resolves.toEqual({ ok: true })
    expect(h.context.pin).toHaveBeenCalledTimes(1)
    expect(h.context.pin.mock.calls[0]).toEqual([])
    const refused = harness({ refuse: true })
    await expect(refused.pin()).rejects.toBeInstanceOf(SenderRefusal)
    const signedOut = harness({ signedIn: false })
    await expect(signedOut.pin()).resolves.toEqual({ ok: false })
    expect(signedOut.context.pin).not.toHaveBeenCalled()
    const blocked = harness({ allowed: false })
    await expect(blocked.pin()).resolves.toEqual({ ok: false })
    expect(blocked.context.pin).not.toHaveBeenCalled()
  })
})
