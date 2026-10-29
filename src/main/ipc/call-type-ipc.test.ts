import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CALL_TYPE_IPC } from '@shared/call-type-ipc'

const m = vi.hoisted(() => ({
  reclassifyFile: vi.fn(async () => ({ ok: true as const, changed: true })),
  listCallTypes: vi.fn(async () => ({ 'a.md': { category: 'sales', source: 'user' } })),
  readRecruiting: vi.fn(async () => ({ roles: [], candidates: [], meetings: 3, expired: 0 })),
  setOwnDomainsProvider: vi.fn(),
  setEmploymentExcludedHandler: vi.fn(),
  retractAllRecruiting: vi.fn(async () => 2),
  authStatus: vi.fn(() => ({ email: 'user@Mantu.com', domain: 'mantu.com', signedIn: true }))
}))
vi.mock('../store', () => ({ getSettings: () => ({}) }))
vi.mock('../auth', () => ({ authStatus: m.authStatus }))
vi.mock('../brain/call-type-port', () => ({ liveCallTypePort: { live: true } }))
vi.mock('../brain/call-type-wiring', () => ({
  reclassifyFile: m.reclassifyFile,
  listCallTypes: m.listCallTypes,
  retractAllRecruiting: m.retractAllRecruiting
}))
vi.mock('../brain/retention-stage', () => ({
  setOwnDomainsProvider: m.setOwnDomainsProvider,
  setEmploymentExcludedHandler: m.setEmploymentExcludedHandler
}))
vi.mock('../brain/recruiting-store', () => ({ readRecruiting: m.readRecruiting }))

import { registerCallTypeIpc } from './call-type-ipc'

type Handler = (event: unknown, raw?: unknown) => Promise<unknown>
function setup(opts: { auth?: boolean; denyMain?: boolean; denyReader?: boolean } = {}) {
  const handlers = new Map<string, Handler>()
  const assertMainWindow = vi.fn(() => {
    if (opts.denyMain) throw new Error('IPC denied: main')
  })
  const assertBrainReader = vi.fn(() => {
    if (opts.denyReader) throw new Error('IPC denied: reader')
  })
  registerCallTypeIpc({
    ipcMain: { handle: (c: string, fn: Handler) => void handlers.set(c, fn) } as never,
    assertMainWindow,
    assertBrainReader,
    requireAuth: () => opts.auth !== false
  })
  return { handlers, assertMainWindow, assertBrainReader }
}
const ev = { sender: { id: 1 } }

beforeEach(() => vi.clearAllMocks())

describe('call-type IPC', () => {
  it('registers all five channels and installs the own-domain provider from the account (domains only)', () => {
    const { handlers } = setup()
    expect([...handlers.keys()].sort()).toEqual(Object.values(CALL_TYPE_IPC).sort())
    const provider = m.setOwnDomainsProvider.mock.calls[0]?.[0] as () => string[]
    expect(provider().sort()).toEqual(['mantu.com'])
    expect(JSON.stringify(provider())).not.toContain('tony')
  })

  it('installs the recruiting retraction as the exclude handler, over the live port', async () => {
    setup()
    const handler = m.setEmploymentExcludedHandler.mock.calls[0]?.[0] as () => Promise<number>
    expect(await handler()).toBe(2)
    expect(m.retractAllRecruiting).toHaveBeenCalledWith({}, { live: true })
  })

  it('sets a type on the main-window channel after the sender check, passing the parsed values only', async () => {
    const { handlers, assertMainWindow } = setup()
    const r = await handlers.get(CALL_TYPE_IPC.set)?.(ev, {
      file: '2026-10-01_1000-x.md',
      callType: 'Sales/Negotiation'
    })
    expect(r).toEqual({ ok: true, changed: true })
    expect(assertMainWindow).toHaveBeenCalledWith(ev)
    expect(m.reclassifyFile).toHaveBeenCalledWith({}, '2026-10-01_1000-x.md', 'Sales/Negotiation', { live: true })
  })

  it.each([
    undefined,
    {},
    { file: 'a.md' },
    { callType: 'sales' },
    { file: '', callType: 'sales' },
    { file: 'a.md', callType: 'unknown' },
    { file: 'a.md', callType: 'sales/bogus' },
    { file: 'a.md', callType: 'sales/demo/extra' },
    { file: 'a.md', callType: 'sales; rm -rf' },
    { file: 'a.md', callType: 'sales', extra: 1 },
    { file: 'x'.repeat(300), callType: 'sales' },
    'sales'
  ])('rejects a malformed payload without touching the brain: %j', async (bad) => {
    const { handlers } = setup()
    for (const ch of [CALL_TYPE_IPC.set, CALL_TYPE_IPC.intelligenceSet])
      expect(await handlers.get(ch)?.(ev, bad)).toEqual({ ok: false, error: 'Invalid request.' })
    expect(m.reclassifyFile).not.toHaveBeenCalled()
  })

  it('signed-out windows get nothing and change nothing', async () => {
    const { handlers } = setup({ auth: false })
    expect(await handlers.get(CALL_TYPE_IPC.list)?.(ev)).toEqual({})
    expect(await handlers.get(CALL_TYPE_IPC.set)?.(ev, { file: 'a.md', callType: 'sales' })).toMatchObject({
      ok: false
    })
    expect(await handlers.get(CALL_TYPE_IPC.intelligenceRecruiting)?.(ev)).toMatchObject({
      candidates: [],
      meetings: 0
    })
    expect(m.reclassifyFile).not.toHaveBeenCalled()
    expect(m.listCallTypes).not.toHaveBeenCalled()
    expect(m.readRecruiting).not.toHaveBeenCalled()
  })

  it('a sender that fails its gate reaches nothing, per channel family', async () => {
    const main = setup({ denyMain: true })
    for (const ch of [CALL_TYPE_IPC.list, CALL_TYPE_IPC.set])
      await expect(main.handlers.get(ch)?.(ev, { file: 'a.md', callType: 'sales' })).rejects.toThrow('IPC denied: main')
    const reader = setup({ denyReader: true })
    for (const ch of [
      CALL_TYPE_IPC.intelligenceList,
      CALL_TYPE_IPC.intelligenceSet,
      CALL_TYPE_IPC.intelligenceRecruiting
    ])
      await expect(reader.handlers.get(ch)?.(ev, { file: 'a.md', callType: 'sales' })).rejects.toThrow(
        'IPC denied: reader'
      )
    expect(m.reclassifyFile).not.toHaveBeenCalled()
    expect(m.listCallTypes).not.toHaveBeenCalled()
    expect(m.readRecruiting).not.toHaveBeenCalled()
  })

  it('the Intelligence window reads the list and the recruiting model through the reader gate', async () => {
    const { handlers, assertBrainReader } = setup()
    expect(await handlers.get(CALL_TYPE_IPC.intelligenceList)?.(ev)).toEqual({
      'a.md': { category: 'sales', source: 'user' }
    })
    expect(await handlers.get(CALL_TYPE_IPC.intelligenceRecruiting)?.(ev)).toMatchObject({ meetings: 3 })
    expect(assertBrainReader).toHaveBeenCalledTimes(2)
  })
})
