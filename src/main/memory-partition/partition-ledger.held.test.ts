import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const refusals = vi.hoisted(() => [] as string[])
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>()
  return {
    ...real,
    rename: async (from: string, to: string) => {
      const code = refusals.shift()
      if (code) throw Object.assign(new Error('held by a virus scanner'), { code })
      await real.rename(from, to)
    }
  }
})

import { fileLedgerIo, loadLedger, saveLedger, type PartitionLedger } from './partition-ledger'

const ADOPTED: PartitionLedger = {
  v: 1,
  legacy: { state: 'adopted', tenantKey: 'a'.repeat(64), ownerKey: 'b'.repeat(64), adoptedAt: 1_800_000_000_000 }
}
const realPlatform = process.platform
let userData: string

beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'synthetic-ledger-'))
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
})
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: realPlatform, configurable: true })
  refusals.length = 0
  rmSync(userData, { recursive: true, force: true })
})

it('records whose the existing data is when Windows holds the new file for a moment', async () => {
  refusals.push('EBUSY', 'EPERM')
  expect(await saveLedger(fileLedgerIo(userData), ADOPTED)).toBe(true)
  expect(await loadLedger(fileLedgerIo(userData))).toEqual({ ok: true, ledger: ADOPTED })
})

it('says so when the file cannot be put in place for another reason', async () => {
  refusals.push('ENOSPC')
  expect(await saveLedger(fileLedgerIo(userData), ADOPTED)).toBe(false)
})
