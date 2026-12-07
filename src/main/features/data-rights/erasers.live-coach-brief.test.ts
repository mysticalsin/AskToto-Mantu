/** Erasing everything removes the saved pre-call briefs, and only the erasing owner's file. */
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DATA_STORES } from '../../../shared/data-store-inventory'
import { createProductionErasers, type ErasureHost } from './erasers'

const roots: string[] = []
afterEach(() => {
  while (roots.length) rmSync(roots.pop() as string, { recursive: true, force: true })
})

const PID = 'a1'.repeat(12)
const OTHER_PID = 'b2'.repeat(12)

describe('live coach brief erasure', () => {
  it('is in the data store inventory as a sealed, owner-partitioned store', () => {
    const row = DATA_STORES.find((r) => r.id === 'live-coach-brief')
    expect(row).toMatchObject({ encryptedAtRest: 'always', scope: 'owner-partition', location: 'user-data' })
    expect(row?.partitionPaths).toEqual(['live-coach-brief/{pid}.bin'])
  })

  it('removes the erasing owner brief file and leaves another partition alone', async () => {
    const userData = realpathSync(mkdtempSync(join(tmpdir(), 'synthetic-brief-erase-')))
    roots.push(userData)
    mkdirSync(join(userData, 'live-coach-brief'))
    writeFileSync(join(userData, 'live-coach-brief', `${PID}.bin`), 'synthetic sealed bytes')
    writeFileSync(join(userData, 'live-coach-brief', `${OTHER_PID}.bin`), 'synthetic sealed bytes')
    const noop = (): never => {
      throw new Error('not called')
    }
    const host = new Proxy(
      { userData: () => userData, partitionId: () => PID },
      { get: (t, k) => (t as never)[k] ?? noop }
    )
    const eraser = createProductionErasers(host as unknown as ErasureHost)['live-coach-brief']
    expect(eraser).toBeDefined()
    expect(await eraser?.present?.()).toBe(true)
    expect((await eraser!.erase()).outcome).toBe('erased')
    expect(existsSync(join(userData, 'live-coach-brief', `${PID}.bin`))).toBe(false)
    expect(existsSync(join(userData, 'live-coach-brief', `${OTHER_PID}.bin`))).toBe(true)
    expect(await eraser?.present?.()).toBe(false)
  })
})
