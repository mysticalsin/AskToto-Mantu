import { describe, expect, it, vi } from 'vitest'
import { HOME_IPC, HOME_WINDOW_CHANNELS } from '@shared/home'
import { readModuleSource } from '../test-helpers/module-source'
import { createHomeOpenPreloadApi } from './home-open'

const invoked: Array<[string, unknown]> = []
const listened: string[] = []
let exposed: { key: string; api: Record<string, (...args: unknown[]) => unknown> } | null = null
vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: (key: string, api: Record<string, (...args: unknown[]) => unknown>) => (exposed = { key, api })
  },
  ipcRenderer: {
    invoke: (channel: string, payload: unknown) => {
      invoked.push([channel, payload])
      return Promise.resolve(null)
    },
    on: (channel: string) => listened.push(channel),
    removeListener: vi.fn()
  }
}))

const CONV = `c_${'a'.repeat(32)}`

/** G51: the Home preload's literal channels are the shared contract's (see the preload's note on chunks). */
describe('Home preload', () => {
  it('exposes metisHome with only the Home actions, on exactly the Home window channels', async () => {
    await import('./home')
    expect(exposed?.key).toBe('metisHome')
    const api = exposed?.api ?? {}
    expect(Object.keys(api).sort()).toEqual(
      [
        'history',
        'markRead',
        'markUnread',
        'onChanged',
        'search',
        'select',
        'setArchived',
        'setPinned',
        'snapshot'
      ].sort()
    )
    await api.snapshot()
    await api.select(CONV)
    await api.markRead(CONV, 't_1')
    await api.markUnread(CONV)
    await api.setArchived(CONV, true)
    await api.setPinned('conversation', CONV, true)
    await api.search('budget', { limit: 20 })
    await api.history(CONV, { limit: 50 })
    ;(api.onChanged as (l: () => void) => () => void)(() => {})
    expect(invoked.map(([c]) => c).sort()).toEqual([...HOME_WINDOW_CHANNELS].sort())
    expect(listened).toEqual([HOME_IPC.changed])
    // Optional fields are omitted, not sent as undefined (the main schemas are strict).
    expect(invoked.find(([c]) => c === HOME_IPC.search)?.[1]).toEqual({ query: 'budget', limit: 20 })
    expect(invoked.find(([c]) => c === HOME_IPC.history)?.[1]).toEqual({ conversationId: CONV, limit: 50 })
    await api.history(CONV, { limit: 50, after: 's2' })
    expect(invoked.filter(([c]) => c === HOME_IPC.history).at(-1)?.[1]).toEqual({
      conversationId: CONV,
      limit: 50,
      after: 's2'
    })
  })

  it('has no value import that would split a preload chunk, and cannot reach the overlay open channel', () => {
    const src = readModuleSource(__dirname, './home').text
    const imports = [...src.matchAll(/^import\s+(?!type\b)[^\n]*from\s+'([^']+)'/gm)].map((m) => m[1])
    expect(imports).toEqual(['electron'])
    expect(src).not.toContain(HOME_IPC.open)
  })
})

describe('overlay open bridge (G51)', () => {
  it('asks main to open Home on the open channel and reports only true as opened', async () => {
    const ipc = { invoke: vi.fn(async () => true) }
    expect(await createHomeOpenPreloadApi(ipc).openHome()).toBe(true)
    expect(ipc.invoke).toHaveBeenCalledWith(HOME_IPC.open)
    ipc.invoke.mockResolvedValueOnce('yes' as never)
    expect(await createHomeOpenPreloadApi(ipc).openHome()).toBe(false)
    ipc.invoke.mockRejectedValueOnce(new Error('denied'))
    expect(await createHomeOpenPreloadApi(ipc).openHome()).toBe(false)
  })
})
