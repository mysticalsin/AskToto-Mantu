import { beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '@shared/ipc'
import { activateCompanyBrainLink, createCompanyBrainLink } from '../brain/foundation/company-link'
import type { Registration } from '../features/custom-mcp/registry'
import { registerHistoryIpc } from './history-ipc'

const searchMeetingsLatest = vi.hoisted(() => vi.fn())
const listMeetings = vi.hoisted(() => vi.fn(async () => []))
const listNewestMeetings = vi.hoisted(() => vi.fn(async () => []))

vi.mock('../history-read', () => ({
  listMeetings,
  listNewestMeetings,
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

  it('what is typed in the search stays on this computer, also with the company knowledge server on', async () => {
    const callTool = vi.fn(async () => ({
      ok: true as const,
      effect: 'read' as const,
      output: { content: [{ type: 'text', text: JSON.stringify([{ type: 'topic', title: 'Acme', body: 'Active' }]) }] }
    }))
    const tool = { name: 'search_pages', effect: 'read', required: ['query'], properties: ['query'], closed: true }
    const row = {
      id: `cmcp-${'a'.repeat(24)}`,
      catalogId: 'company-brain',
      state: 'enabled',
      tools: [tool],
      allowedTools: ['search_pages']
    }
    const link = createCompanyBrainLink({
      enabled: () => true,
      registry: { list: async () => [row as unknown as Registration] },
      service: { callTool: callTool as never }
    })
    activateCompanyBrainLink(link)
    try {
      searchMeetingsLatest.mockResolvedValue({ hits: [], total: 0 })
      const handlers = register(() => true)
      await expect(handlers.get(IPC.recallSearch)?.({}, 'acme')).resolves.toEqual({ hits: [], total: 0 })
      expect(callTool).not.toHaveBeenCalled()
      // The server is there and answers: only Ask may reach it.
      expect((await link.askBlock('acme'))?.block).toContain('Acme')
    } finally {
      activateCompanyBrainLink(null)
    }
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

describe('history IPC recall list', () => {
  beforeEach(() => {
    listMeetings.mockClear()
    listNewestMeetings.mockClear()
  })

  it('answers a first page from the newest meetings only, and everyone else with the full list', async () => {
    const handlers = register(() => true) as Map<string, (event: unknown, trace?: unknown, n?: unknown) => unknown>
    await handlers.get(IPC.recallList)?.({}, undefined, 100)
    expect(listNewestMeetings).toHaveBeenCalledExactlyOnceWith(100)
    expect(listMeetings).not.toHaveBeenCalled()
    await handlers.get(IPC.recallList)?.({})
    expect(listMeetings).toHaveBeenCalledOnce()
  })

  it('a signed-out first page is empty and reads nothing', async () => {
    const handlers = register(() => false) as Map<string, (event: unknown, trace?: unknown, n?: unknown) => unknown>
    await expect(handlers.get(IPC.recallList)?.({}, undefined, 100)).resolves.toEqual([])
    expect(listNewestMeetings).not.toHaveBeenCalled()
  })
  it('a failed list, first page or search crosses without the path or file name in its error', async () => {
    const failure = new Error("EACCES: permission denied, open '/somewhere/2026-01-05_100000-weekly.md'")
    listMeetings.mockRejectedValueOnce(failure)
    listNewestMeetings.mockRejectedValueOnce(failure)
    searchMeetingsLatest.mockRejectedValueOnce(failure)
    const handlers = register(() => true) as Map<string, (event: unknown, first?: unknown, n?: unknown) => unknown>
    const asked = [
      handlers.get(IPC.recallList)?.({}),
      handlers.get(IPC.recallList)?.({}, undefined, 100),
      handlers.get(IPC.recallSearch)?.({}, 'acme')
    ]
    await Promise.all(asked.map((answer) => expect(answer).rejects.toThrow(/^History could not be read\.$/)))
  })
})
