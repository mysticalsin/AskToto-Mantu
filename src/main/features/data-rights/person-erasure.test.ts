import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PersonErasureReceiptSchema, type PersonErasureReceipt } from '@shared/person-erasure'
import { DATA_STORES } from '@shared/data-store-inventory'
import type { ForgetResult } from '../../brain/forget-person'
import {
  appendPersonErasureReceipt,
  erasePerson,
  personErasureExceptions,
  personErasureReceiptLogFile
} from './person-erasure'

const counts = { extractions: 2, items: 9, entities: 3, journal: 2, marks: 1, copies: 1, graph: 4, wiki_pages: 3 }
const found = (over: Partial<Extract<ForgetResult, { found: true }>> = {}): ForgetResult => ({
  ok: true,
  found: true,
  complete: true,
  idHash: 'abcdef012345',
  counts,
  ...over
})

let dir: string | null = null
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = null
})

const deps = (forget: ForgetResult, append = vi.fn(async (_receipt: PersonErasureReceipt) => undefined)) => ({
  forget: vi.fn(async () => forget),
  appendReceipt: append,
  now: () => 1_725_000_000_000,
  newId: () => '0123456789abcdef0123456789abcdef',
  audit: vi.fn()
})

describe('person erasure as a data-rights action', () => {
  it('takes the stores it cannot reach from the data-store inventory, not from a list of its own', () => {
    const external = DATA_STORES.filter((e) => e.onPersonForget === 'external').map((e) => e.id)
    expect(external.length).toBeGreaterThan(0)
    expect(personErasureExceptions().map((e) => e.store)).toEqual(external)
    expect(personErasureExceptions().every((e) => /^[a-z0-9-]+$/.test(e.code))).toBe(true)
  })

  it('writes one content-free receipt after a successful erasure', async () => {
    const d = deps(found())
    const result = await erasePerson(d, 'quentin-vale')
    expect(result).toMatchObject({ ok: true, found: true })
    expect(d.forget).toHaveBeenCalledWith('quentin-vale')
    const receipt = d.appendReceipt.mock.calls[0]?.[0]
    expect(PersonErasureReceiptSchema.safeParse(receipt).success).toBe(true)
    expect(receipt).toMatchObject({ idHash: 'abcdef012345', complete: true, at: 1_725_000_000_000 })
    expect(JSON.stringify(receipt)).not.toMatch(/quentin|vale/i)
    expect(d.audit).toHaveBeenCalledWith(expect.objectContaining({ receiptWritten: true }))
  })

  it('records an incomplete erasure as incomplete, so it can be finished and proven', async () => {
    const d = deps(found({ complete: false }))
    await erasePerson(d, 'x')
    expect(d.appendReceipt.mock.calls[0]?.[0]).toMatchObject({ complete: false })
  })

  it('writes no receipt when nothing was found or the erasure failed', async () => {
    const none = deps({ ok: true, found: false, idHash: 'abcdef012345' })
    expect(await erasePerson(none, 'x')).toEqual({ ok: true, found: false, idHash: 'abcdef012345' })
    expect(none.appendReceipt).not.toHaveBeenCalled()
    const failed = deps({ ok: false, error: 'nope' })
    expect(await erasePerson(failed, 'x')).toEqual({ ok: false, error: 'nope' })
    expect(failed.appendReceipt).not.toHaveBeenCalled()
  })

  it('a receipt that cannot be written never undoes or hides the erasure', async () => {
    const d = deps(
      found(),
      vi.fn(async (_receipt: PersonErasureReceipt) => Promise.reject(new Error('disk full')))
    )
    expect(await erasePerson(d, 'x')).toMatchObject({ ok: true, found: true, complete: true })
    expect(d.audit).toHaveBeenCalledWith(expect.objectContaining({ receiptWritten: false }))
  })

  it('the receipt log lives in the inventoried data-rights folder, appends JSON lines, and refuses a receipt with extra fields', async () => {
    dir = mkdtempSync(join(tmpdir(), 'person-erasure-'))
    const file = personErasureReceiptLogFile(dir)
    expect(file).toBe(join(dir, 'data-rights', 'person-erasure-receipts.jsonl'))
    const receipt = {
      receiptId: '0123456789abcdef0123456789abcdef',
      at: 1,
      idHash: 'abcdef012345',
      complete: true,
      counts,
      exceptions: []
    }
    await appendPersonErasureReceipt(file, receipt)
    await appendPersonErasureReceipt(file, receipt)
    expect(readFileSync(file, 'utf8').trim().split('\n')).toHaveLength(2)
    await expect(appendPersonErasureReceipt(file, { ...receipt, name: 'Quentin Vale' } as never)).rejects.toThrow()
    expect(readFileSync(file, 'utf8')).not.toMatch(/quentin/i)
  })
})
