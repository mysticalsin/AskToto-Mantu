// A pin taken before a store purge must not write afterwards (d64c97fe07).
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Settings } from '@shared/ipc'
import fc from 'fast-check'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { purgeBrain } from '../brain/store'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import {
  assertMemoryOpen,
  noteStorePurge,
  pinnedMemoryOpen,
  resetMemoryAccessForTests,
  runInPartition
} from './memory-access'

vi.mock('electron')

const SEED = 20261129
const roots: string[] = []

afterEach(() => {
  resetMemoryAccessForTests()
  while (roots.length) rmSync(roots.pop() as string, { recursive: true, force: true })
})

describe('writes pinned before a store purge are refused (d64c97fe07)', () => {
  it('purges after the pin refuse it, and a later pin is open', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 6 }),
        fc.integer({ min: 0, max: 6 }),
        (before, after) => {
          resetMemoryAccessForTests()
          for (let i = 0; i < before; i++) noteStorePurge()
          runInPartition('legacy', () => {
            expect(pinnedMemoryOpen()).toBe(true)
            expect(() => assertMemoryOpen()).not.toThrow()
            for (let i = 0; i < after; i++) noteStorePurge()
            if (after === 0) {
              expect(pinnedMemoryOpen()).toBe(true)
              expect(() => assertMemoryOpen()).not.toThrow()
            } else {
              expect(pinnedMemoryOpen()).toBe(false)
              expect(() => assertMemoryOpen()).toThrowError(
                expect.objectContaining({ name: 'MemoryClosedError', status: 'stale' })
              )
            }
          })
          expect(pinnedMemoryOpen()).toBe(false)
          expect(runInPartition('legacy', () => pinnedMemoryOpen())).toBe(true)
          expect(() => assertMemoryOpen()).not.toThrow()
        }
      ),
      { seed: SEED, numRuns: 200 }
    )
  })

  it('a pin for another partition is stale even when nothing was purged', () => {
    fc.assert(
      fc.property(fc.string({ minLength: 1, maxLength: 12 }).filter((id) => id !== 'legacy'), (id) => {
        resetMemoryAccessForTests()
        runInPartition(id, () => {
          expect(pinnedMemoryOpen()).toBe(false)
          expect(() => assertMemoryOpen()).toThrowError(
            expect.objectContaining({ name: 'MemoryClosedError', status: 'stale' })
          )
        })
      }),
      { seed: SEED, numRuns: 200 }
    )
  })

  it('purgeBrain closes a pin taken before the wipe', () => {
    useStorageForTests()
    const meetingsFolder = realpathSync(mkdtempSync(join(tmpdir(), 'synthetic-purge-')))
    roots.push(meetingsFolder)
    const settings = { meetingsFolder, encryptTranscripts: false } as Settings
    resetMemoryAccessForTests()
    runInPartition('legacy', () => {
      expect(pinnedMemoryOpen()).toBe(true)
      expect(purgeBrain(settings, { mode: 'erase' })).toEqual({ ok: true })
      expect(pinnedMemoryOpen()).toBe(false)
      expect(() => assertMemoryOpen()).toThrowError(
        expect.objectContaining({ name: 'MemoryClosedError', status: 'stale' })
      )
    })
  })
})
