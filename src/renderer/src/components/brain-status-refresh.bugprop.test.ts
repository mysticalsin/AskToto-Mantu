// Status reads that resolve out of order must not overwrite a newer one (37dda3e811).
import type { BrainStatus } from '@shared/brain'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  applyBrainSnapshot,
  applyStatusRead,
  createStatusSequencer,
  failStatusRead,
  type StatusSetters
} from './brain-status-refresh'

const SEED = 20261129

function status(revision: number): BrainStatus {
  return { revision } as BrainStatus
}

describe('brain status reads stay in begin order (37dda3e811)', () => {
  it('any apply order keeps the highest token that was applied', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 6 }).chain((n) =>
          fc.shuffledSubarray([...Array(n).keys()], { minLength: n, maxLength: n }).map((order) => ({ n, order }))
        ),
        ({ n, order }) => {
          const seq = createStatusSequencer()
          const tokens = Array.from({ length: n }, () => seq.begin())
          let shown = -1
          const set: StatusSetters = {
            setStatus: (next) => {
              shown = next?.revision ?? -1
            },
            setStatusError: () => undefined
          }
          let winner = -1
          for (const index of order) {
            const accepted = applyStatusRead(seq, tokens[index] ?? 0, status(index), null, set)
            if (accepted) winner = index
            else expect(shown).not.toBe(index)
          }
          expect(winner).toBe(n - 1)
          expect(shown).toBe(n - 1)
          expect(applyStatusRead(seq, tokens[winner] ?? 0, status(winner), 'synthetic', set)).toBe(false)
          expect(shown).toBe(n - 1)
        }
      ),
      { seed: SEED, numRuns: 200 }
    )
  })

  it('a stale snapshot still writes its data and leaves the newer status', () => {
    fc.assert(
      fc.property(fc.integer({ min: 2, max: 6 }), fc.integer({ min: 0, max: 4 }), (n, olderIndex) => {
        const seq = createStatusSequencer()
        const tokens = Array.from({ length: n }, () => seq.begin())
        const older = olderIndex % (n - 1)
        let shown = -1
        let wrote = 0
        const set: StatusSetters = {
          setStatus: (next) => {
            shown = next?.revision ?? -1
          },
          setStatusError: () => undefined,
          setError: () => undefined
        }
        expect(applyStatusRead(seq, tokens[n - 1] ?? 0, status(n - 1), null, set)).toBe(true)
        const fresh = applyBrainSnapshot(seq, tokens[older] ?? 0, status(older), set, () => {
          wrote += 1
        })
        expect(fresh).toBe(false)
        expect(wrote).toBe(1)
        expect(shown).toBe(n - 1)
      }),
      { seed: SEED, numRuns: 200 }
    )
  })

  it('a failed read reports only when it is the newest one begun', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 6 }), fc.integer({ min: 0, max: 5 }), (n, failAt) => {
        const seq = createStatusSequencer()
        const tokens = Array.from({ length: n }, () => seq.begin())
        const index = failAt % n
        let shown = -1
        failStatusRead(seq, tokens[index] ?? 0, () => {
          shown = index
        })
        expect(shown).toBe(index === n - 1 ? index : -1)
      }),
      { seed: SEED, numRuns: 200 }
    )
  })
})
