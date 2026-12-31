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

import { createErasureFence, erasureFenceFile } from './erasure-fence'

const OWNER = 'a'.repeat(24)
const ERASED_AT = 1_800_000_000_000
const realPlatform = process.platform
let userData: string

beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'synthetic-fence-'))
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
})
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: realPlatform, configurable: true })
  refusals.length = 0
  rmSync(userData, { recursive: true, force: true })
})

it('records an erasure when Windows holds the new file for a moment', async () => {
  refusals.push('EBUSY', 'EPERM')
  expect(await createErasureFence(erasureFenceFile(userData)).record(OWNER, 'receipt-1', ERASED_AT)).toBe(true)
  const next = createErasureFence(erasureFenceFile(userData))
  await next.ready
  expect(next.erasedAt(OWNER)).toBe(ERASED_AT)
})

it('hides nothing when the record could not be written, because nothing is erased then', async () => {
  const fence = createErasureFence(erasureFenceFile(userData))
  expect(await fence.record(OWNER, 'receipt-1', ERASED_AT)).toBe(true)
  refusals.push('ENOSPC')
  expect(await fence.record(OWNER, 'receipt-2', ERASED_AT + 60_000)).toBe(false)
  expect(fence.erasedAt(OWNER)).toBe(ERASED_AT)
})
