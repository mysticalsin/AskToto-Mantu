import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { auditMeetingRef } from './audit-meeting-ref'

describe('auditMeetingRef (G95 P-03)', () => {
  it('keeps the date-time stamp and drops the title slug', () => {
    expect(auditMeetingRef('2026-10-25_143005-q3-budget-review.md')).toBe('2026-10-25_143005')
    expect(auditMeetingRef('2026-10-25_143005-q3-budget-review-2.md')).toBe('2026-10-25_143005')
  })

  it('keeps the stamp of an encrypted (opaque) name and of a path', () => {
    expect(auditMeetingRef('2026-10-25_143005-9f2c61d0aa31.md')).toBe('2026-10-25_143005')
    expect(auditMeetingRef(join('some', 'folder', '2026-10-25_143005-secret-deal.md'))).toBe('2026-10-25_143005')
  })

  it('never echoes a name that does not start with a stamp', () => {
    expect(auditMeetingRef('a.md')).toBe('other')
    expect(auditMeetingRef('acme-renewal-call.md')).toBe('other')
    expect(auditMeetingRef('')).toBe('other')
  })
})

const MAIN = __dirname
function sources(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) {
      if (name !== 'node_modules' && name !== '__fixtures__') out.push(...sources(path))
    } else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(path)
  }
  return out
}

describe('no audit event carries a meeting file name (G95 P-03)', () => {
  it('no transcript.* or recall.* audit call in src/main passes a `file` field', () => {
    const call = /[aA]udit(?:Log)?\(\s*'(?:transcript|recall)\.[a-z_.]+'\s*,\s*\{[^}]*\bfile\b\s*[:,}]/
    const offenders = sources(MAIN).filter((file) => call.test(readFileSync(file, 'utf8')))
    expect(offenders.map((f) => f.slice(MAIN.length))).toEqual([])
  })
})
