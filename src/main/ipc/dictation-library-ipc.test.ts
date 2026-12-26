import { describe, expect, it, vi } from 'vitest'
import { DICTATION_LIBRARY_IPC } from '@shared/dictation-library'
import { registerDictationLibraryIpc } from './dictation-library-ipc'
import { SenderRefusal, type AuthorizeSender } from './sender-auth'

const ID = 'a'.repeat(32)

function harness(options: { signedIn?: boolean; refuse?: boolean } = {}) {
  const handlers = new Map<string, (event: unknown, raw?: unknown) => Promise<unknown>>()
  const surfaces: Array<{ surface: string; requireOwner: boolean; allowedFrames: string }> = []
  const memory = {
    dictionaryAdd: vi.fn(async () => ({ ok: true, count: 1 })),
    historyList: vi.fn(async () => ({ status: 'ok' as const, entries: [] })),
    historyRemove: vi.fn(async () => ({ ok: true, count: 1 })),
    historyClear: vi.fn(async () => ({ ok: true, count: 3 }))
  }
  const authorizeSender = ((_event: unknown, o: { surface: string; requireOwner: boolean; allowedFrames: string }) => {
    surfaces.push(o)
    if (options.refuse) throw new SenderRefusal('wrong-window', o.surface)
    return null
  }) as unknown as AuthorizeSender
  registerDictationLibraryIpc({
    ipcMain: { handle: (channel: string, fn: never) => void handlers.set(channel, fn) },
    authorizeSender,
    requireAuth: () => options.signedIn ?? true,
    memory
  })
  return { handlers, surfaces, memory, call: (channel: string, raw?: unknown) => handlers.get(channel)!({}, raw) }
}

describe('dictation library IPC', () => {
  it('registers exactly its four channels, each behind the main-window top-frame sender gate', async () => {
    const h = harness()
    expect([...h.handlers.keys()].sort()).toEqual(Object.values(DICTATION_LIBRARY_IPC).sort())
    await h.call(DICTATION_LIBRARY_IPC.dictionaryAdd, { preferred: 'Métis' })
    await h.call(DICTATION_LIBRARY_IPC.historyList)
    await h.call(DICTATION_LIBRARY_IPC.historyRemove, { id: ID })
    await h.call(DICTATION_LIBRARY_IPC.historyClear)
    expect(h.surfaces).toHaveLength(4)
    for (const s of h.surfaces) {
      expect(s).toMatchObject({ requireOwner: false, allowedFrames: 'main-window-top' })
      expect(s.surface).toMatch(/^dictation\.library\./)
    }
  })

  it('a refused sender reaches nothing', async () => {
    const h = harness({ refuse: true })
    for (const channel of Object.values(DICTATION_LIBRARY_IPC))
      await expect(h.call(channel, { id: ID, preferred: 'x' })).rejects.toBeInstanceOf(SenderRefusal)
    for (const fn of Object.values(h.memory)) expect(fn).not.toHaveBeenCalled()
  })

  it('signed out: reads are empty and writes are refused without touching the memory', async () => {
    const h = harness({ signedIn: false })
    expect(await h.call(DICTATION_LIBRARY_IPC.historyList)).toEqual({ status: 'unavailable', entries: [] })
    expect(await h.call(DICTATION_LIBRARY_IPC.dictionaryAdd, { preferred: 'x' })).toEqual({ ok: false, count: 0 })
    expect(await h.call(DICTATION_LIBRARY_IPC.historyRemove, { id: ID })).toEqual({ ok: false, count: 0 })
    expect(await h.call(DICTATION_LIBRARY_IPC.historyClear)).toEqual({ ok: false, count: 0 })
    for (const fn of Object.values(h.memory)) expect(fn).not.toHaveBeenCalled()
  })

  it('validates payloads strictly before main acts', async () => {
    const h = harness()
    const refused = { ok: false, count: 0 }
    expect(await h.call(DICTATION_LIBRARY_IPC.dictionaryAdd, { preferred: '' })).toEqual(refused)
    expect(await h.call(DICTATION_LIBRARY_IPC.dictionaryAdd, { preferred: 'a', evil: 1 })).toEqual(refused)
    expect(await h.call(DICTATION_LIBRARY_IPC.dictionaryAdd, 'nope')).toEqual(refused)
    expect(await h.call(DICTATION_LIBRARY_IPC.historyRemove, { id: 'bad' })).toEqual(refused)
    expect(h.memory.dictionaryAdd).not.toHaveBeenCalled()
    expect(h.memory.historyRemove).not.toHaveBeenCalled()
  })

  it('passes validated input through and answers with content-free results', async () => {
    const h = harness()
    expect(await h.call(DICTATION_LIBRARY_IPC.dictionaryAdd, { preferred: 'Métis', heard: 'metis' })).toEqual({
      ok: true,
      count: 1
    })
    expect(h.memory.dictionaryAdd).toHaveBeenCalledWith({ preferred: 'Métis', heard: 'metis' })
    expect(await h.call(DICTATION_LIBRARY_IPC.historyClear)).toEqual({ ok: true, count: 3 })
  })

  it('a throwing memory degrades to the fallback, never an error with text in it', async () => {
    const h = harness()
    h.memory.historyList.mockRejectedValueOnce(new Error('secret words'))
    h.memory.historyClear.mockRejectedValueOnce(new Error('secret words'))
    expect(await h.call(DICTATION_LIBRARY_IPC.historyList)).toEqual({ status: 'unavailable', entries: [] })
    expect(await h.call(DICTATION_LIBRARY_IPC.historyClear)).toEqual({ ok: false, count: 0 })
  })
})
