import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import { IPC } from '@shared/ipc'

const hit = { file: '2026-04-02-north.md', title: 'North pier' }
const h = vi.hoisted(() => ({
  search: vi.fn(async (_query: string) => ({ hits: [hit], total: 1 })),
  company: vi.fn((_query: string) => Promise.resolve(''))
}))

vi.mock('../store', () => ({ getSettings: () => ({}) }))
vi.mock('../logger', () => ({ auditLog: vi.fn() }))
vi.mock('../meeting-path', () => ({ safeMeetingBasename: (file: string) => file }))
vi.mock('../transcripts', () => ({ resolveMeetingsFolder: () => '' }))
vi.mock('../history-actions', () => ({ meetingOpenTarget: vi.fn() }))
vi.mock('../recall', () => ({ openExplicitly: vi.fn() }))
vi.mock('../history-read', () => ({
  listMeetings: vi.fn(async () => []),
  searchMeetingsLatest: (query: string) => h.search(query)
}))
vi.mock('../features/custom-mcp/company-link', () => ({
  companyRecallLine: (query: string) => h.company(query)
}))

import { HISTORY_COMPANY_WAIT_MS, registerHistoryIpc } from './history-ipc'

function searchHandler(requireAuth = true, assert: () => void = () => undefined) {
  const handlers = new Map<string, (event: IpcMainInvokeEvent, query?: string) => Promise<unknown>>()
  registerHistoryIpc({
    ipcMain: {
      handle: (channel, fn) => {
        handlers.set(channel, fn as (event: IpcMainInvokeEvent, query?: string) => Promise<unknown>)
      }
    },
    assertMainWindow: assert,
    requireAuth: () => requireAuth,
    history: { traceList: (_trace, run) => run() },
    openPath: async () => ''
  })
  const run = handlers.get(IPC.recallSearch)
  if (!run) throw new Error('missing handler')
  return run
}

describe('history search does not wait out a company call', () => {
  const event = {} as IpcMainInvokeEvent

  beforeEach(() => {
    h.search.mockReset()
    h.company.mockReset()
    h.search.mockImplementation(async () => ({ hits: [hit], total: 1 }))
    h.company.mockImplementation(() => Promise.resolve(''))
  })

  it('returns the meeting hit without a company line when the company call never answers', async () => {
    h.company.mockImplementation(() => new Promise(() => undefined))
    const run = searchHandler()
    const started = Date.now()
    const result = await Promise.race([
      run(event, 'north pier').then((value) => ({ kind: 'done' as const, value })),
      new Promise<{ kind: 'held' }>((resolve) => setTimeout(() => resolve({ kind: 'held' }), 500))
    ])
    expect(Date.now() - started).toBeLessThan(500)
    expect(result).toMatchObject({ kind: 'done', value: { hits: [hit], total: 1 } })
    if (result.kind === 'done') expect(result.value).not.toHaveProperty('companyLine')
    expect(h.search).toHaveBeenCalledTimes(1)
    expect(h.company).toHaveBeenCalledTimes(1)
  })

  it('keeps a company line that is ready inside the budget', async () => {
    expect(HISTORY_COMPANY_WAIT_MS).toBeGreaterThan(0)
    expect(HISTORY_COMPANY_WAIT_MS).toBeLessThan(400)
    h.company.mockResolvedValue('Company knowledge: North pier')
    const run = searchHandler()
    await expect(run(event, 'north pier')).resolves.toMatchObject({
      hits: [hit],
      total: 1,
      companyLine: 'Company knowledge: North pier'
    })
  })

  it('still drops an empty line, a long line past the cap, and a line that contains an address', async () => {
    const run = searchHandler()
    h.company.mockResolvedValue('')
    await expect(run(event, 'north')).resolves.not.toHaveProperty('companyLine')
    h.company.mockResolvedValue(`Company knowledge: ${'n'.repeat(300)}`)
    const long = await run(event, 'north')
    expect(long).toMatchObject({ hits: [hit], total: 1 })
    expect(String((long as { companyLine?: string }).companyLine)).toHaveLength(240)
    h.company.mockResolvedValue('see https://files.example/note')
    await expect(run(event, 'north')).resolves.not.toHaveProperty('companyLine')
  })

  it('does not call search or the company line when the seat is signed out', async () => {
    const run = searchHandler(false)
    await expect(run(event, 'north')).resolves.toEqual({ hits: [], total: 0 })
    expect(h.search).not.toHaveBeenCalled()
    expect(h.company).not.toHaveBeenCalled()
  })

  it('refuses a search from outside the main window before any call', async () => {
    const run = searchHandler(true, () => {
      throw new Error('not main window')
    })
    await expect(run(event, 'north')).rejects.toThrow('not main window')
    expect(h.search).not.toHaveBeenCalled()
    expect(h.company).not.toHaveBeenCalled()
  })
})
