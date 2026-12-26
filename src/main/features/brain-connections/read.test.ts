import { describe, expect, it, vi } from 'vitest'
import { readBrainConnection } from './read'

describe('readBrainConnection', () => {
  it('asks the mocked server once and returns customers, deals and meetings', async () => {
    const call = vi.fn(async () => ({
      ok: true,
      text: JSON.stringify({
        results: [
          { title: 'Northwind', why: 'customer' },
          { title: 'Renewal', why: 'deal' },
          { title: 'Last Tuesday', why: 'past meeting' }
        ]
      })
    }))
    const texts = await readBrainConnection(['create_note', 'search'], 'Northwind; renewal', call)
    expect(call).toHaveBeenCalledWith('search', { query: 'Northwind; renewal' })
    expect(texts[0]).toContain('Northwind')
    expect(texts[0]).toContain('deal')
    expect(texts[0]).toContain('past meeting')
  })

  it('returns nothing when the server fails, the tool is a write, or the query is empty', async () => {
    const call = vi.fn(async () => ({ ok: false, text: 'fixture-token' }))
    expect(await readBrainConnection(['search'], 'acme', call)).toEqual([])
    expect(await readBrainConnection(['create_deal'], 'acme', vi.fn())).toEqual([])
    expect(await readBrainConnection(['search'], '   ', vi.fn())).toEqual([])
    expect(call).toHaveBeenCalledTimes(1)
  })
})
