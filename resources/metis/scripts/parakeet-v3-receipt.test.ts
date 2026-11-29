import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

interface TimedRow {
  identical: boolean
  ms: number
  baselineMs: number
}

interface Candidate {
  id: string
  skipped?: string
  error?: string
  textIdentical?: boolean
  ms?: number
  baselineMs?: number
  rows?: Record<string, TimedRow>
}

function ships(candidate: Candidate): boolean {
  if (candidate.skipped || candidate.error) return false
  if (candidate.rows) {
    const rows = Object.values(candidate.rows)
    if (rows.length === 0) return false
    return rows.every((row) => row.identical && row.ms < row.baselineMs)
  }
  return candidate.textIdentical === true && (candidate.ms ?? 0) < (candidate.baselineMs ?? 0)
}

describe('pinned Parakeet measurement', () => {
  const dir = dirname(fileURLToPath(import.meta.url))
  const receipt = JSON.parse(readFileSync(join(dir, 'parakeet-v3-receipt.json'), 'utf8')) as {
    coremlProviderToken: boolean
    fixtures: Record<string, { wer?: number; noTailIdentical: boolean; baselineMs: number }>
    candidates: Candidate[]
  }
  it('keeps the half-second tail because dropping it changes a fixture', () => {
    expect(receipt.fixtures.fr.noTailIdentical).toBe(false)
    expect(receipt.fixtures.en.wer).toBe(0)
  })

  it('records a perfect English score and ships no slower or unstable candidate', () => {
    expect(receipt.coremlProviderToken).toBe(false)
    expect(receipt.fixtures.en.wer).toBe(0)
    expect(receipt.fixtures.en.baselineMs).toBeLessThan(700)
    expect(receipt.candidates.filter(ships)).toEqual([])
  })
})

function parakeetNotes(): string {
  let dir = dirname(fileURLToPath(import.meta.url))
  for (let hop = 0; hop < 8; hop += 1) {
    const candidate = join(dir, 'factory', 'PARAKEET-V3-NOTES.md')
    if (existsSync(candidate)) return readFileSync(candidate, 'utf8')
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  throw new Error('PARAKEET-V3-NOTES.md was not found')
}

describe('Parakeet notes match the hand-off', () => {
  it('says uncovered broker audio is copied, and the route list is cloud-only', () => {
    const notes = parakeetNotes()
    expect(notes).not.toContain('cannot be pulled back')
    expect(notes).not.toContain('are dropped when that sender is cancelled')
    expect(notes).not.toContain('A lean package still has its approved-route list')
    expect(notes).toContain('no final has covered')
    expect(notes).toContain('only for a lean cloud-only profile')
  })
})
