import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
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

function readParakeetNotes(startDir: string): string | null {
  let dir = startDir
  for (let hop = 0; hop < 8; hop += 1) {
    const candidate = join(dir, 'factory', 'PARAKEET-V3-NOTES.md')
    if (existsSync(candidate)) return readFileSync(candidate, 'utf8')
    if (existsSync(join(dir, 'package.json'))) return null
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}

function expectHandOff(notes: string): void {
  expect(notes).not.toContain('cannot be pulled back')
  expect(notes).not.toContain('are dropped when that sender is cancelled')
  expect(notes).not.toContain('A lean package still has its approved-route list')
  expect(notes).toContain('no final has covered')
  expect(notes).toContain('only for a lean cloud-only profile')
}

describe('Parakeet notes stay inside the product tree', () => {
  it('does not climb out of this checkout to factory notes', () => {
    expect(readParakeetNotes(dirname(fileURLToPath(import.meta.url)))).toBeNull()
  })

  it('returns null instead of throwing when the product tree has no notes', () => {
    const root = mkdtempSync(join(tmpdir(), 'parakeet-absent-'))
    try {
      mkdirSync(join(root, 'app', 'scripts'), { recursive: true })
      writeFileSync(join(root, 'app', 'package.json'), '{}\n')
      expect(readParakeetNotes(join(root, 'app', 'scripts'))).toBeNull()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('ignores factory notes that sit above the product root', () => {
    const outer = mkdtempSync(join(tmpdir(), 'parakeet-outer-'))
    try {
      mkdirSync(join(outer, 'factory'), { recursive: true })
      writeFileSync(join(outer, 'factory', 'PARAKEET-V3-NOTES.md'), 'cannot be pulled back\n')
      const product = join(outer, 'app')
      mkdirSync(join(product, 'scripts'), { recursive: true })
      writeFileSync(join(product, 'package.json'), '{}\n')
      expect(readParakeetNotes(join(product, 'scripts'))).toBeNull()
    } finally {
      rmSync(outer, { recursive: true, force: true })
    }
  })

  it('prefers notes inside the product root over a parent copy', () => {
    const outer = mkdtempSync(join(tmpdir(), 'parakeet-prefer-'))
    try {
      mkdirSync(join(outer, 'factory'), { recursive: true })
      writeFileSync(join(outer, 'factory', 'PARAKEET-V3-NOTES.md'), 'cannot be pulled back\n')
      const product = join(outer, 'app')
      mkdirSync(join(product, 'factory'), { recursive: true })
      mkdirSync(join(product, 'scripts'), { recursive: true })
      writeFileSync(join(product, 'package.json'), '{}\n')
      const body = ['samples no final has covered are copied', 'only for a lean cloud-only profile'].join('\n')
      writeFileSync(join(product, 'factory', 'PARAKEET-V3-NOTES.md'), body)
      const notes = readParakeetNotes(join(product, 'scripts'))
      if (notes === null) throw new Error('in-repo notes were not read')
      expectHandOff(notes)
    } finally {
      rmSync(outer, { recursive: true, force: true })
    }
  })

  it('checks hand-off sentences when the notes file is inside the product root', () => {
    const root = mkdtempSync(join(tmpdir(), 'parakeet-inside-'))
    try {
      mkdirSync(join(root, 'factory'), { recursive: true })
      mkdirSync(join(root, 'scripts'), { recursive: true })
      writeFileSync(join(root, 'package.json'), '{}\n')
      const body = [
        'samples no final has covered are copied',
        'only for a lean cloud-only profile',
      ].join('\n')
      writeFileSync(join(root, 'factory', 'PARAKEET-V3-NOTES.md'), body)
      const notes = readParakeetNotes(join(root, 'scripts'))
      if (notes === null) throw new Error('in-repo notes were not read')
      expectHandOff(notes)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
