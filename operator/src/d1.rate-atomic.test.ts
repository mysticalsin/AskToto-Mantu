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

  it('resets an expired window once and still limits the calls that arrive with it', async () => {
    const db = migratedDb()
    const store = d1Store(sqliteD1(db))
    const windowMs = 60_000
    const start = 1_000
    await store.hitRate('device-a', start, windowMs, 2)
    await store.hitRate('device-a', start, windowMs, 2)
    await store.hitRate('device-a', start, windowMs, 2)
    const now = start + windowMs + 1
    const max = 2
    const calls = 5
    const results = await Promise.all(
      Array.from({ length: calls }, () => store.hitRate('device-a', now, windowMs, max))
    )
    expect(results.filter((limited) => limited).length).toBe(calls - max)
    const row = db.prepare('SELECT window_start, count FROM rate_limits WHERE device_id = ?').get('device-a') as {
      window_start: number
      count: number
    }
    expect(row.window_start).toBe(now)
    expect(row.count).toBe(calls)
  })

  it('does not reset at exactly windowMs, then resets to count 1 one millisecond later', async () => {
    const db = migratedDb()
    const store = d1Store(sqliteD1(db))
    const windowMs = 60_000
    const start = 1_000
    const read = () =>
      db.prepare('SELECT window_start, count FROM rate_limits WHERE device_id = ?').get('device-b') as {
        window_start: number
        count: number
      }
    await store.hitRate('device-b', start, windowMs, 10)
    const exact = start + windowMs
    await store.hitRate('device-b', exact, windowMs, 10)
    const atEdge = read()
    expect(atEdge.window_start).toBe(start)
    expect(atEdge.count).toBe(2)
    const now = exact + 1
    await store.hitRate('device-b', now, windowMs, 10)
    const reset = read()
    expect(reset.count).toBe(1)
    expect(reset.window_start).toBe(now)
    await store.hitRate('device-b', now, windowMs, 10)
    const next = read()
    expect(next.count).toBe(2)
    expect(next.window_start).toBe(now)
  })
})
