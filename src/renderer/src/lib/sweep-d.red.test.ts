/**
 * Sweep D speech privacy contract, copied unchanged from 7a7f6498.
 * Do not skip, xfail, or todo it. Do not loosen it to match the defect.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { DATA_DISCLOSURES } from '../../../test-helpers/data-disclosure'

describe('sweep D: user-facing punctuation and platform copy', () => {
  it('the speech privacy row does not name Parakeet', () => {
    const audio = DATA_DISCLOSURES.find((row) => row.id === 'speech-audio')
    expect(audio?.leavesDeviceDetail ?? '').not.toMatch(/Parakeet/)
  })
})

describe('sweep D red file', () => {
  it('does not skip, xfail, or todo', () => {
    const self = readFileSync(new URL(import.meta.url), 'utf8')
    expect(self).not.toMatch(/\b(?:it|test|describe)\.skip\b|\bxit\(|\bxdescribe\(|\bit\.todo\(|\.fails\(/)
  })
})
