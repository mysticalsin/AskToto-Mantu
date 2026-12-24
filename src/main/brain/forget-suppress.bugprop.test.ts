// An unreadable suppression list must never be replaced (b546ac346a).
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Settings } from '@shared/ipc'
import fc from 'fast-check'
import { afterEach, describe, expect, it } from 'vitest'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import { resetMemoryAccessForTests } from '../memory-partition/memory-access'
import { settleBrainWritesForTests } from '../test-helpers/settle-brain-writes'
import { brainDir, FORGOTTEN_FILE } from './brain-root'
import { formHash, formHashes } from './forget-scrub'
import {
  addSuppressedForms,
  ensureSuppressionSalt,
  SuppressionListUnreadableError,
  suppressionCount
} from './forget-suppress'

const SEED = 20261129
const TORN = '{"v":1,"salt":"0123456789abcdef0123456789abcdef","hashes":["aa11bb22"'

const dirs: string[] = []
afterEach(async () => {
  await settleBrainWritesForTests()
  resetMemoryAccessForTests()
  while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true })
})

function settings(): Settings {
  useStorageForTests()
  resetMemoryAccessForTests()
  const folder = mkdtempSync(join(tmpdir(), 'synthetic-suppress-'))
  dirs.push(folder)
  return { meetingsFolder: folder, encryptTranscripts: false } as Settings
}

function plantTorn(s: Settings): string {
  const path = join(brainDir(s), FORGOTTEN_FILE)
  mkdirSync(brainDir(s), { recursive: true })
  writeFileSync(path, TORN)
  return path
}

const forms = fc.array(fc.string({ maxLength: 24 }), { maxLength: 8 })

describe('unreadable suppression list is never replaced (b546ac346a)', () => {
  it('any form list leaves the torn bytes alone', async () => {
    await fc.assert(
      fc.asyncProperty(forms, async (batch) => {
        const s = settings()
        const path = plantTorn(s)
        await expect(addSuppressedForms(s, batch)).rejects.toBeInstanceOf(SuppressionListUnreadableError)
        expect(readFileSync(path, 'utf8')).toBe(TORN)
        await expect(ensureSuppressionSalt(s)).rejects.toBeInstanceOf(SuppressionListUnreadableError)
        expect(readFileSync(path, 'utf8')).toBe(TORN)
      }),
      { seed: SEED, numRuns: 40 }
    )
  })

  it('a readable list stores folded hashes once, and short forms add nothing', async () => {
    await fc.assert(
      fc.asyncProperty(forms, async (batch) => {
        const s = settings()
        const first = await addSuppressedForms(s, batch)
        const again = await addSuppressedForms(s, batch)
        expect(again).toBe(0)
        const file = readFileSync(join(brainDir(s), FORGOTTEN_FILE), 'utf8')
        const parsed = JSON.parse(file) as { v: number; salt: string; hashes: string[] }
        expect(parsed.v).toBe(1)
        expect(parsed.hashes).toHaveLength(suppressionCount(s))
        for (const form of batch) {
          if (form.trim().length < 3) continue
          expect(parsed.hashes).not.toContain(form)
          expect(parsed.hashes).toContain(formHash(parsed.salt, form))
        }
        const folded = batch.filter((form) => form.trim().length >= 3)
        expect(parsed.hashes).toHaveLength(new Set(folded.flatMap((form) => formHashes(parsed.salt, form))).size)
        expect(first).toBe(parsed.hashes.length)
      }),
      { seed: SEED, numRuns: 40 }
    )
  })
})
