/**
 * Sweep D red tests (Windows parity, copy, admin, unfinished UI).
 * They describe the contract and fail on preview-v5 7c1f3102.
 * Do not skip, xfail, or todo them. Do not loosen them to match the defect.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DATA_DISCLOSURES } from '@shared/data-disclosure'

const ROOT = join(__dirname, '../../../..')
const src = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8')

describe('sweep D: a visible coach card is not a fixed sentence', () => {
  it('Next is not the placeholder sentence', () => {
    const sidecar = src('src/renderer/src/components/RightEdgeSidecar.tsx')
    const next = sidecar.slice(sidecar.indexOf('data-coach-next'), sidecar.indexOf('coach-edge-foot'))
    expect(next).not.toContain('A shorter next step lands after this one.')
  })
})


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
