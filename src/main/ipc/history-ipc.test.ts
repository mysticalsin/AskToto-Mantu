import { beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '@shared/ipc'
import { registerHistoryIpc } from './history-ipc'

const searchMeetingsLatest = vi.hoisted(() => vi.fn())

vi.mock('../history-read', () => ({
  listMeetings: vi.fn(async () => []),
  searchMeetingsLatest
}))
vi.mock('../recall', () => ({ openExplicitly: vi.fn(async () => ({ ok: false, error: '' })) }))
vi.mock('../store', () => ({ getSettings: vi.fn(() => ({})) }))
vi.mock('../logger', () => ({ auditLog: vi.fn() }))

function register(requireAuth: () => boolean) {
  const handlers = new Map<string, (event: unknown, query: string) => unknown>()
  registerHistoryIpc({
    ipcMain: {
      handle: (channel, handler) => {
        handlers.set(channel, handler as (event: unknown, query: string) => unknown)
      }
    },
    assertMainWindow: () => undefined,
    requireAuth,
    history: { traceList: async (_trace, run) => run() },
    openPath: async () => ''
  })
  return handlers
}

describe('history IPC recall search [BUG-H-T1131-036]', () => {
  beforeEach(() => {
    searchMeetingsLatest.mockReset()
  })

  it('AC-2: signed-out history returns empty', async () => {
    const handlers = register(() => false)
    const result = await handlers.get(IPC.recallSearch)?.({}, 'acme')
    expect(result).toEqual({ hits: [], total: 0, authRequired: true })
    expect(searchMeetingsLatest).not.toHaveBeenCalled()
  })

  it('a signed-out empty query is withheld, not an error', async () => {
    const handlers = register(() => false)
    expect(await handlers.get(IPC.recallSearch)?.({}, '')).toEqual({
      hits: [],
      total: 0,
      authRequired: true
    })
    expect(await handlers.get(IPC.recallSearch)?.({}, undefined as unknown as string)).toEqual({
      hits: [],
      total: 0,
      authRequired: true
    })
    expect(searchMeetingsLatest).not.toHaveBeenCalled()
  })

  it('a signed-in recallSearch still searches', async () => {
    searchMeetingsLatest.mockResolvedValue({ hits: [], total: 0 })
    const handlers = register(() => true)
    await expect(handlers.get(IPC.recallSearch)?.({}, 'acme')).resolves.toEqual({ hits: [], total: 0 })
    expect(searchMeetingsLatest).toHaveBeenCalledExactlyOnceWith('acme')
  })

  it('does not search when the sender is not the main window', async () => {
    const handlers = new Map<string, (event: unknown, query: string) => unknown>()
    registerHistoryIpc({
      ipcMain: {
        handle: (channel, handler) => {
          handlers.set(channel, handler as (event: unknown, query: string) => unknown)
        }
      },
      assertMainWindow: () => {
        throw new Error('Untrusted sender')
      },
      requireAuth: () => true,
      history: { traceList: async (_trace, run) => run() },
      openPath: async () => ''
    })
    expect(() => handlers.get(IPC.recallSearch)?.({}, 'acme')).toThrow('Untrusted sender')
    expect(searchMeetingsLatest).not.toHaveBeenCalled()
  })
})
