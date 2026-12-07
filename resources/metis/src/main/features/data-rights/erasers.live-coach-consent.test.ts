/** Erasing everything removes the live coach consent records, and only the erasing owner's file. */
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createProductionErasers, type ErasureHost } from './erasers'

const roots: string[] = []
afterEach(() => {
  while (roots.length) rmSync(roots.pop() as string, { recursive: true, force: true })
})

const PID = 'a1'.repeat(12)
const OTHER_PID = 'b2'.repeat(12)

describe('live coach consent erasure', () => {
  it('removes the erasing owner consent file and leaves another partition alone', async () => {
    const userData = realpathSync(mkdtempSync(join(tmpdir(), 'synthetic-coach-erase-')))
    roots.push(userData)
    mkdirSync(join(userData, 'live-coach'))
    writeFileSync(join(userData, 'live-coach', `${PID}.bin`), 'synthetic sealed bytes')
    writeFileSync(join(userData, 'live-coach', `${OTHER_PID}.bin`), 'synthetic sealed bytes')
    const noop = (): never => {
      throw new Error('not called')
    }
    const host = new Proxy(
      { userData: () => userData, partitionId: () => PID },
      { get: (t, k) => (t as never)[k] ?? noop }
    )
    const eraser = createProductionErasers(host as unknown as ErasureHost)['live-coach-consent']!
    expect(await eraser.present?.()).toBe(true)
    expect((await eraser.erase()).outcome).toBe('erased')
    expect(existsSync(join(userData, 'live-coach', `${PID}.bin`))).toBe(false)
    expect(existsSync(join(userData, 'live-coach', `${OTHER_PID}.bin`))).toBe(true)
    expect(await eraser.present?.()).toBe(false)
  })
})
