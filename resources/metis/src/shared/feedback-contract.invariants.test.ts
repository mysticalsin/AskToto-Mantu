import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { FEEDBACK_UUID_V4 } from './feedback-contract'

const SEED = 20261128
const RUNS = 200

describe('feedback report id', () => {
  it('INV-53 the outbox id pattern accepts only a UUID v4, checked on generated ids', () => {
    fc.assert(
      fc.property(fc.uuid({ version: 4 }), (id) => {
        const version = `${id.slice(0, 14)}1${id.slice(15)}`
        const variant = `${id.slice(0, 19)}0${id.slice(20)}`
        return (
          FEEDBACK_UUID_V4.test(id) &&
          FEEDBACK_UUID_V4.test(id.toUpperCase()) &&
          !FEEDBACK_UUID_V4.test(version) &&
          !FEEDBACK_UUID_V4.test(variant)
        )
      }),
      { seed: SEED, numRuns: RUNS }
    )
    fc.assert(
      fc.property(fc.uuid({ version: [1, 2, 3, 5] }), (id) => FEEDBACK_UUID_V4.test(id) === false),
      { seed: SEED, numRuns: RUNS }
    )
    fc.assert(
      fc.property(fc.string({ maxLength: 20 }), (value) => FEEDBACK_UUID_V4.test(value) === false),
      { seed: SEED, numRuns: RUNS }
    )
  })
})
