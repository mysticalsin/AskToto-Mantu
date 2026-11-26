import type { Settings } from '@shared/ipc'
import { describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  audit: vi.fn(),
  forget: vi.fn(),
  append: vi.fn()
}))
vi.mock('electron', () => ({ app: { getPath: () => '/synthetic/userData' } }))
vi.mock('../logger', () => ({ auditLog: h.audit, mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../brain/forget-person', () => ({ forgetPerson: h.forget }))
vi.mock('../features/data-rights', async () => ({
  appendPersonErasureReceipt: h.append,
  erasePerson: (await import('../features/data-rights/person-erasure')).erasePerson,
  personErasureReceiptLogFile: () => '/synthetic/receipts.jsonl'
}))

import { forgetPersonWithReceipt } from './brain-governance-live'

describe('QA-2121 forgetPersonWithReceipt', () => {
  it('audits (content-free) when the receipt cannot be written, and still returns the erasure result', async () => {
    h.forget.mockResolvedValue({
      ok: true,
      found: true,
      complete: true,
      idHash: 'abcdef012345',
      counts: { extractions: 0, items: 0, entities: 0, journal: 0, marks: 0, copies: 0, graph: 0, wiki_pages: 0 }
    })
    h.append.mockRejectedValue(new Error('disk full: /secret/path'))
    const result = await forgetPersonWithReceipt({} as Settings, 'someone')
    expect(result).toMatchObject({ ok: true, found: true, complete: true })
    expect(h.audit).toHaveBeenCalledWith('brain.person_forgotten', { receiptWritten: false, idHash: 'abcdef012345' })
    expect(JSON.stringify(h.audit.mock.calls)).not.toContain('secret')
  })
})
