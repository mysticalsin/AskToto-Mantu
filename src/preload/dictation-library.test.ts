import { describe, expect, it, vi } from 'vitest'
import { DICTATION_LIBRARY_IPC } from '../shared/dictation-library'
import { createDictationLibraryPreloadApi } from './dictation-library'

const ID = 'a'.repeat(32)
const fakeIpc = (replies: Record<string, unknown> = {}) => ({
  invoke: vi.fn(async (channel: string) => replies[channel])
})

describe('dictation library preload bridge', () => {
  it('exposes only add word, list history, delete one, delete all', () => {
    const api = createDictationLibraryPreloadApi(fakeIpc() as never).dictationLibrary
    expect(Object.keys(api).sort()).toEqual(['addWord', 'clearHistory', 'listHistory', 'removeHistoryEntry'])
  })

  it('validates the history list and falls back to empty on anything else', async () => {
    const good = { status: 'ok', entries: [{ id: ID, text: 'hello there', atMs: 4 }] }
    const ok = createDictationLibraryPreloadApi(fakeIpc({ [DICTATION_LIBRARY_IPC.historyList]: good }) as never)
    expect(await ok.dictationLibrary.listHistory()).toEqual(good)
    for (const bad of [null, 'x', { status: 'ok', entries: [{ id: ID, text: '', atMs: 1 }] }, { ...good, extra: 1 }]) {
      const api = createDictationLibraryPreloadApi(fakeIpc({ [DICTATION_LIBRARY_IPC.historyList]: bad }) as never)
      expect(await api.dictationLibrary.listHistory()).toEqual({ status: 'unavailable', entries: [] })
    }
  })

  it('sends only the validated shapes and never throws', async () => {
    const ipc = fakeIpc({
      [DICTATION_LIBRARY_IPC.dictionaryAdd]: { ok: true, count: 1 },
      [DICTATION_LIBRARY_IPC.historyRemove]: 'garbage'
    })
    const api = createDictationLibraryPreloadApi(ipc as never).dictationLibrary
    expect(await api.addWord('Métis')).toEqual({ ok: true, count: 1 })
    expect(ipc.invoke).toHaveBeenCalledWith(DICTATION_LIBRARY_IPC.dictionaryAdd, { preferred: 'Métis' })
    await api.addWord('Kubernetes', 'cooper nettie')
    expect(ipc.invoke).toHaveBeenLastCalledWith(DICTATION_LIBRARY_IPC.dictionaryAdd, {
      preferred: 'Kubernetes',
      heard: 'cooper nettie'
    })
    expect(await api.removeHistoryEntry(ID)).toEqual({ ok: false, count: 0 })
    const broken = { invoke: vi.fn(async () => Promise.reject(new Error('gone'))) }
    expect(await createDictationLibraryPreloadApi(broken as never).dictationLibrary.clearHistory()).toEqual({
      ok: false,
      count: 0
    })
  })
})
