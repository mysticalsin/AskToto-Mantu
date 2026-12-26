/** Path and payload checks for a company share from a brain record. */
import { describe, expect, it } from 'vitest'
import type { BrainStructureView } from '@shared/brain-structure'
import {
  acceptablePreviewLine,
  beginShare,
  endShare,
  parseShareResult,
  parseShareView,
  recordSharePath,
  resetShareFlights,
  shareOpen,
  watchShare
} from './record-share'

const PREVIEW_LINE = 'Ada Quarry\nHarbor lead'

function view(over: Partial<BrainStructureView> = {}): BrainStructureView {
  return { ok: true, line: PREVIEW_LINE, items: [], progress: '', ...over }
}

describe('recordSharePath keeps the brain path checks', () => {
  it('maps a person, an account, and a deal onto foundation folders', () => {
    expect(recordSharePath('person', 'ada-quarry')).toBe('people/ada-quarry.md')
    expect(recordSharePath('account', 'acme-corp')).toBe('organizations/acme-corp.md')
    expect(recordSharePath('deal', 'latam-sap')).toBe('projects/latam-sap.md')
  })

  it('uses forward slashes only, including a Windows reserved suffix and a hashed slug', () => {
    for (const id of ['aux-x', 'con-x', 'x-0123abcd', 'a'.repeat(60)]) {
      const path = recordSharePath('person', id)
      expect(path).toBe(`people/${id}.md`)
      expect(path).not.toContain('\\')
      expect(path?.includes('/')).toBe(true)
    }
  })

  it('rejects traversal, absolute, drive, backslash, and empty ids', () => {
    for (const id of ['', '.', '..', '../people/ada', 'people/ada', 'ada\\quarry', '/ada', 'C:ada', 'c:ada']) {
      expect(recordSharePath('person', id)).toBeNull()
      expect(recordSharePath('account', id)).toBeNull()
      expect(recordSharePath('deal', id)).toBeNull()
    }
  })

  it('rejects uppercase, spaces, newlines, and slugs the brain writer never emits', () => {
    for (const id of ['Ada', 'ada_quarry', ' ada', 'ada ', 'ada\n', 'a--b', '-ada', 'ada-', 'a'.repeat(81)]) {
      expect(recordSharePath('person', id)).toBeNull()
    }
  })

  it('rejects Windows device names on every kind', () => {
    for (const id of ['con', 'prn', 'aux', 'nul', 'com1', 'com9', 'lpt1', 'lpt9']) {
      expect(recordSharePath('person', id)).toBeNull()
      expect(recordSharePath('deal', id)).toBeNull()
    }
    expect(recordSharePath('person', 'com')).toBe('people/com.md')
  })
})

describe('share responses', () => {
  it('accepts a preview line and a share acknowledgement', () => {
    expect(parseShareView(view())).toEqual({ ok: true, line: PREVIEW_LINE })
    expect(parseShareResult(view({ line: '' }))).toEqual({ ok: true })
  })

  it('treats a missing body, a numeric line, and a non-object as unusable', () => {
    expect(parseShareView(null)).toBeNull()
    expect(parseShareView(undefined)).toBeNull()
    expect(parseShareView('ok')).toBeNull()
    expect(parseShareView([])).toBeNull()
    expect(parseShareView({ ok: true })).toBeNull()
    expect(parseShareView({ ok: true, line: 12 })).toBeNull()
    expect(parseShareView({ ok: 'true', line: PREVIEW_LINE })).toBeNull()
    expect(parseShareResult(undefined)).toBeNull()
    expect(parseShareResult({ ok: true, line: 4 })).toEqual({ ok: true })
  })

  it('keeps a refusal code and fills a blank one', () => {
    expect(parseShareView({ ok: false, error: 'refused', line: 'SECRET BODY' })).toEqual({
      ok: false,
      error: 'refused'
    })
    expect(parseShareView({ ok: false, error: '' })).toEqual({ ok: false, error: 'invalid' })
    expect(parseShareResult({ ok: false })).toEqual({ ok: false, error: 'invalid' })
  })
})

describe('acceptablePreviewLine', () => {
  it('accepts a Windows line ending and rejects a bidi override', () => {
    expect(acceptablePreviewLine('Ada Quarry\r\nHarbor lead')).toBe(true)
    expect(acceptablePreviewLine('Ada\nHarbor')).toBe(true)
    expect(acceptablePreviewLine('Ada\u202Equarry')).toBe(false)
    expect(acceptablePreviewLine('Ada\u2066quarry')).toBe(false)
    expect(acceptablePreviewLine('Ada\u202Aquarry')).toBe(false)
    expect(acceptablePreviewLine('Ada\u2069quarry')).toBe(false)
  })
})

describe('one open share per path', () => {
  afterEach(() => {
    resetShareFlights()
  })

  it('holds one open share per path until that send settles', () => {
    const seen: boolean[] = []
    const stop = watchShare('people/ada-quarry.md', (ok) => {
      seen.push(ok)
    })
    expect(beginShare('people/ada-quarry.md')).toBe(true)
    expect(beginShare('people/ada-quarry.md')).toBe(false)
    expect(shareOpen('people/ada-quarry.md')).toBe(true)
    expect(beginShare('organizations/acme-corp.md')).toBe(true)
    endShare('people/ada-quarry.md', true)
    expect(seen).toEqual([true])
    expect(shareOpen('people/ada-quarry.md')).toBe(false)
    expect(beginShare('people/ada-quarry.md')).toBe(true)
    stop()
    endShare('people/ada-quarry.md', false)
    expect(seen).toEqual([true])
    endShare('organizations/acme-corp.md', false)
  })
})
