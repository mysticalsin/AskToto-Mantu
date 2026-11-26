import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BRAIN_GOVERNANCE_IPC } from '@shared/brain-governance-ipc'

const m = vi.hoisted(() => ({
  markBrainChanged: vi.fn(async () => undefined),
  secondPassStatus: vi.fn(() => ({
    running: false,
    total: 0,
    done: 0,
    failed: 0,
    stoppedBecause: null,
    pending: 2,
    analysed: 1,
    allowed: true
  })),
  startSecondPassBackfill: vi.fn(() => ({ started: true as const, total: 2 })),
  readBrainRetentionPolicy: vi.fn(() => ({
    enabled: true,
    opportunityPass: true,
    coaching: false,
    employment: 'recruiting' as const
  })),
  adminBrainPolicyStatus: vi.fn(() => ({ body: null, verified: true })),
  operatorManaged: vi.fn(() => true)
}))
vi.mock('../brain/ingest', () => ({ markBrainChanged: m.markBrainChanged }))
vi.mock('../brain/second-pass-backfill', () => ({
  secondPassStatus: m.secondPassStatus,
  startSecondPassBackfill: m.startSecondPassBackfill
}))
vi.mock('../brain/retention-stage', () => ({ readBrainRetentionPolicy: m.readBrainRetentionPolicy }))
vi.mock('../brain-policy-client', () => ({ adminBrainPolicyStatus: m.adminBrainPolicyStatus }))
vi.mock('../operator-seat', () => ({ operatorManaged: m.operatorManaged }))
vi.mock('../brain/forget-person', () => ({ forgetPerson: vi.fn() }))

import { registerBrainGovernanceIpc } from './brain-governance-ipc'

type Handler = (event: unknown, raw?: unknown) => unknown
const counts = { extractions: 1, items: 4, entities: 2, journal: 1, marks: 0, copies: 0, graph: 3, wiki_pages: 2 }

function setup(opts: { auth?: boolean; denyMain?: boolean; denyReader?: boolean } = {}) {
  const handlers = new Map<string, Handler>()
  const assertMainWindow = vi.fn(() => {
    if (opts.denyMain) throw new Error('IPC denied: main')
  })
  const assertBrainReader = vi.fn(() => {
    if (opts.denyReader) throw new Error('IPC denied: reader')
  })
  const forget = vi.fn(async () => ({
    ok: true as const,
    found: true as const,
    complete: true,
    idHash: 'abc123abc123',
    counts
  }))
  registerBrainGovernanceIpc({
    ipcMain: { handle: (c: string, fn: Handler) => void handlers.set(c, fn) } as never,
    assertMainWindow,
    assertBrainReader,
    requireAuth: () => opts.auth !== false,
    settings: () => ({}) as never,
    secondPass: { live: true } as never,
    forget: forget as never
  })
  return { handlers, assertMainWindow, assertBrainReader, forget }
}
const ev = { sender: { id: 1 } }

beforeEach(() => vi.clearAllMocks())

describe('brain governance IPC', () => {
  it('registers exactly the four channels', () => {
    expect([...setup().handlers.keys()].sort()).toEqual(Object.values(BRAIN_GOVERNANCE_IPC).sort())
  })

  describe('forget a person (destructive: main window only)', () => {
    it('checks the sender first, then sign-in, then the payload; the Intelligence reader gate is never enough', async () => {
      const { handlers, assertMainWindow, assertBrainReader, forget } = setup({ denyMain: true })
      await expect(
        Promise.resolve().then(() => handlers.get(BRAIN_GOVERNANCE_IPC.forgetPerson)?.(ev, { id: 'p' }))
      ).rejects.toThrow('denied: main')
      expect(assertMainWindow).toHaveBeenCalledTimes(1)
      expect(assertBrainReader).not.toHaveBeenCalled()
      expect(forget).not.toHaveBeenCalled()
    })

    it('refuses when signed out, and refuses malformed or extra payload fields without calling the eraser', async () => {
      const out = setup({ auth: false })
      expect(await out.handlers.get(BRAIN_GOVERNANCE_IPC.forgetPerson)?.(ev, { id: 'p' })).toMatchObject({ ok: false })
      expect(out.forget).not.toHaveBeenCalled()
      const { handlers, forget } = setup()
      for (const bad of [
        undefined,
        null,
        'p',
        {},
        { id: '' },
        { id: 'x'.repeat(201) },
        { id: 'p', path: '/etc' },
        { id: 5 }
      ])
        expect(await handlers.get(BRAIN_GOVERNANCE_IPC.forgetPerson)?.(ev, bad)).toEqual({
          ok: false,
          error: 'Invalid request.'
        })
      expect(forget).not.toHaveBeenCalled()
    })

    it('erases, tells the brain it changed, and returns counts and a short hash only', async () => {
      const { handlers, forget } = setup()
      const r = await handlers.get(BRAIN_GOVERNANCE_IPC.forgetPerson)?.(ev, { id: '  quentin-vale ' })
      expect(forget).toHaveBeenCalledWith({}, 'quentin-vale')
      expect(m.markBrainChanged).toHaveBeenCalledTimes(1)
      expect(r).toEqual({ ok: true, found: true, complete: true, idHash: 'abc123abc123', counts })
      expect(JSON.stringify(r)).not.toMatch(/quentin|vale/i)
    })

    it('an unknown person is reported without touching the brain', async () => {
      const { handlers, forget } = setup()
      forget.mockResolvedValueOnce({ ok: true, found: false, idHash: 'zzz' } as never)
      expect(await handlers.get(BRAIN_GOVERNANCE_IPC.forgetPerson)?.(ev, { id: 'nobody' })).toEqual({
        ok: true,
        found: false
      })
      expect(m.markBrainChanged).not.toHaveBeenCalled()
    })

    it('passes an eraser failure through as a plain error', async () => {
      const { handlers, forget } = setup()
      forget.mockResolvedValueOnce({ ok: false, error: 'try again' } as never)
      expect(await handlers.get(BRAIN_GOVERNANCE_IPC.forgetPerson)?.(ev, { id: 'p' })).toEqual({
        ok: false,
        error: 'try again'
      })
    })
  })

  describe('second pass and status (reader gate)', () => {
    it('status and start check the reader gate, not the main-window gate', async () => {
      const { handlers, assertMainWindow, assertBrainReader } = setup()
      expect(await handlers.get(BRAIN_GOVERNANCE_IPC.secondPassStatus)?.(ev)).toMatchObject({ pending: 2 })
      expect(await handlers.get(BRAIN_GOVERNANCE_IPC.secondPassStart)?.(ev)).toEqual({ started: true, total: 2 })
      expect(assertBrainReader).toHaveBeenCalledTimes(2)
      expect(assertMainWindow).not.toHaveBeenCalled()
      expect(m.startSecondPassBackfill).toHaveBeenCalledWith({}, { live: true })
    })

    it('a stranger window is refused before anything runs', async () => {
      const { handlers } = setup({ denyReader: true })
      expect(() => handlers.get(BRAIN_GOVERNANCE_IPC.secondPassStart)?.(ev)).toThrow('denied: reader')
      expect(() => handlers.get(BRAIN_GOVERNANCE_IPC.status)?.(ev)).toThrow('denied: reader')
      expect(m.startSecondPassBackfill).not.toHaveBeenCalled()
    })

    it('signed out: no status and no run', async () => {
      const { handlers } = setup({ auth: false })
      expect(await handlers.get(BRAIN_GOVERNANCE_IPC.secondPassStatus)?.(ev)).toBeNull()
      expect(await handlers.get(BRAIN_GOVERNANCE_IPC.secondPassStart)?.(ev)).toEqual({
        started: false,
        reason: 'signed-out'
      })
      expect(m.startSecondPassBackfill).not.toHaveBeenCalled()
    })

    it('the governance status reports what the policy allows and nothing else', async () => {
      const { handlers } = setup()
      expect(await handlers.get(BRAIN_GOVERNANCE_IPC.status)?.(ev)).toEqual({
        managed: true,
        verified: true,
        enabled: true,
        opportunityPass: true,
        coaching: false,
        employment: 'recruiting'
      })
    })
  })
})
