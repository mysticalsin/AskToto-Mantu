import { posix } from 'node:path'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { safeMeetingBasename } from './meeting-path'

const SEED = 20261128
const RUNS = 200
const BOOKKEEPING = new Set(['index.md', 'readme.md'])
const DRIVE_LETTERS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('')

function acceptableBasename(file: unknown): string | null {
  const normalized = posix.basename(String(file ?? '').replace(/\\/g, '/'))
  if (!normalized || normalized === '.' || normalized === '..' || normalized === '.md') return null
  if (/^[a-z]:/i.test(normalized)) return null
  if (!normalized.endsWith('.md')) return null
  if (BOOKKEEPING.has(normalized.toLowerCase())) return null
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
        }
      ),
      { seed: SEED, numRuns: RUNS }
    )
  })

  it('INV-47 bug class: backslash traversal cannot escape the meetings folder', () => {
    expect(safeMeetingBasename('..\\..\\secret.md')).toBe('secret.md')
    expect(safeMeetingBasename('foo/../../other.md')).toBe('other.md')
    expect(safeMeetingBasename('C:\\Users\\x\\notes.md')).toBe('notes.md')
    expect(safeMeetingBasename('..\\..\\index.md')).toBeNull()
    expect(safeMeetingBasename('..\\..\\INDEX.md')).toBeNull()
    expect(safeMeetingBasename('..\\..\\readme.md')).toBeNull()
    expect(safeMeetingBasename('C:secret.md')).toBeNull()
    expect(safeMeetingBasename('.md')).toBeNull()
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

  it('INV-47 bug class: drive-relative paths and case-varied bookkeeping names are always refused', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...DRIVE_LETTERS),
        fc.stringMatching(/^[a-zA-Z0-9._-]{1,20}$/),
        (drive, stem) => safeMeetingBasename(`${drive}:${stem}.md`) === null
      ),
      { seed: SEED, numRuns: RUNS }
    )
    fc.assert(
      fc.property(
        fc.constantFrom('', '../', '..\\', 'dir/'),
        fc.constantFrom('index', 'readme'),
        fc.array(fc.boolean(), { minLength: 6, maxLength: 6 }),
        (prefix, base, mask) => {
          const varied = [...base].map((ch, i) => (mask[i] ? ch.toUpperCase() : ch.toLowerCase())).join('')
          return safeMeetingBasename(`${prefix}${varied}.md`) === null
        }
      ),
      { seed: SEED, numRuns: RUNS }
    )
  })
})
