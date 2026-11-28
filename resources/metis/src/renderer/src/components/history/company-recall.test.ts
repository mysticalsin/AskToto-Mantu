import { afterEach, describe, expect, it } from 'vitest'
import { companyRecallNotice } from './company-recall-notice'
import { fetchHistory } from './list-fetch'
import { emptyHistoryCopy } from './list-status'

type SearchResult = { hits: []; total: number; companyLine?: string }

function install(
  search: (query: string) => Promise<SearchResult>,
  list: () => Promise<unknown[]> = async () => []
): void {
  Object.assign(globalThis, { window: { toto: { recallSearch: search, recallList: list } } })
}

afterEach(async () => {
  install(async () => ({ hits: [], total: 0 }))
  await fetchHistory('')
})

describe('company knowledge on History search', () => {
  it('drops a company line that carries an address or a broken line', async () => {
    install(async () => ({ hits: [], total: 0, companyLine: 'see https://files.example/mcp' }))
    await fetchHistory('north')
    expect(companyRecallNotice()).toBe('')
    expect(emptyHistoryCopy('north')).toBe('No matching meetings.')
    install(async () => ({ hits: [], total: 0, companyLine: 'Company knowledge:\nNorth pier' }))
    await fetchHistory('north')
    expect(companyRecallNotice()).toBe('Company knowledge: North pier')
    expect(companyRecallNotice()).not.toContain('\n')
  })

  it('keeps the newer search when an older one answers late', async () => {
    let release: (value: SearchResult) => void = () => undefined
    const slow = new Promise<SearchResult>((resolve) => {
      release = resolve
    })
    install((query) =>
      query === 'slow' ? slow : Promise.resolve({ hits: [], total: 0, companyLine: 'Company knowledge: Later' })
    )
    const first = fetchHistory('slow')
    await fetchHistory('later')
    release({ hits: [], total: 0, companyLine: 'Company knowledge: Stale' })
    await first
    expect(companyRecallNotice()).toBe('Company knowledge: Later')
    expect(emptyHistoryCopy('later')).toBe('No matching meetings. Company knowledge: Later')
  })
})
