import { basename } from 'node:path'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { safeMeetingBasename } from './meeting-path'

const SEED = 20261128
const RUNS = 200
const BOOKKEEPING = new Set(['index.md', 'README.md'])

function acceptableBasename(file: unknown): string | null {
  const normalized = basename(String(file ?? '').replace(/\\/g, '/'))
  if (!normalized || normalized === '.' || normalized === '..') return null
  if (!normalized.endsWith('.md')) return null
  if (BOOKKEEPING.has(normalized)) return null
  if (normalized.includes('\0') || normalized.includes('/') || normalized.includes('\\')) return null
  return normalized
}

describe('INV-47 meeting path', () => {
  it('INV-47 a renderer file name is a single markdown basename or null', () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.string({ maxLength: 80 }), fc.constant(null), fc.integer(), fc.constant(undefined)),
        (file) => {
        const name = safeMeetingBasename(file)
        return name === acceptableBasename(file)
      }),
      { seed: SEED, numRuns: RUNS }
    )
  })

  it('INV-47 bug class: backslash traversal cannot escape the meetings folder', () => {
    expect(safeMeetingBasename('..\\..\\secret.md')).toBe('secret.md')
    expect(safeMeetingBasename('foo/../../other.md')).toBe('other.md')
    expect(safeMeetingBasename('C:\\Users\\x\\notes.md')).toBe('notes.md')
    expect(safeMeetingBasename('..\\..\\index.md')).toBeNull()
    expect(safeMeetingBasename('notes.md.')).toBeNull()
    expect(safeMeetingBasename('dir/index.md')).toBeNull()
    expect(safeMeetingBasename('my-index.md')).toBe('my-index.md')
    fc.assert(
      fc.property(fc.string({ maxLength: 40 }), (segment) => {
        const name = safeMeetingBasename(`..\\..\\${segment}`)
        return name === null || (!name.includes('\\') && !name.includes('/'))
      }),
      { seed: SEED, numRuns: RUNS }
    )
  })
})
