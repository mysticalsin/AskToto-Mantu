/**
 * Concurrent hits share one D1 row. The counter has to move in the same statement that decides the
 * limit, or two calls can both read the same count and both stay under it.
 */
import { describe, expect, it } from 'vitest'
import { d1Store, type D1DatabaseLike } from './d1'
import { migratedDb, sqliteD1 } from './test-d1'

describe('D1 hitRate under concurrent calls', () => {
  it('allows at most max of the calls that arrive together', async () => {
    const db = migratedDb()
    const store = d1Store(sqliteD1(db))
    const max = 2
    const calls = 5
    const results = await Promise.all(
      Array.from({ length: calls }, () => store.hitRate('device-a', 5_000, 60_000, max))
    )
    expect(results.filter((limited) => limited).length).toBe(calls - max)
    const row = db.prepare('SELECT count FROM rate_limits WHERE device_id = ?').get('device-a') as {
      count: number
    }
    expect(row.count).toBe(calls)
  })

  it('does not allow the call when RETURNING yields no row', async () => {
    const stmt = {
      bind() {
        return stmt
      },
      async first() {
        return null
      },
      async all() {
        return { results: [] }
      },
      async run() {
        return {}
      }
    }
    const db: D1DatabaseLike = { prepare: () => stmt }
    const store = d1Store(db)
    expect(await store.hitRate('device-a', 5_000, 60_000, 2)).toBe(true)
  })
})
