import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { ACCENT_ERROR_MARGIN, ACCENT_RECORDED, judgeAccent } from './accent-ceilings'

const require = createRequire(import.meta.url)
const { wordErrorCounts } = require('./normalize.mjs') as {
  wordErrorCounts: (reference: string, hypothesis: string) => { errors: number; refWords: number }
}

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')
const manifest = JSON.parse(readFileSync(join(root, 'test-fixtures/asr-bench/manifest.json'), 'utf8')) as {
  clips: { id: string; reference: string; seconds: number }[]
}

function clip(id: string): { reference: string; seconds: number; refWords: number } {
  const row = manifest.clips.find((item) => item.id === id)
  if (!row) throw new Error(`missing clip ${id}`)
  const counts = wordErrorCounts(row.reference, row.reference)
  return { reference: row.reference, seconds: row.seconds, refWords: counts.refWords }
}

describe('accent WER ceilings', () => {
  it('pins fr-ca-fast and en-in-clean to the M192 error counts plus a margin', () => {
    expect(ACCENT_RECORDED['fr-ca-fast']).toEqual({ errors: 9, wer: 0.145 })
    expect(ACCENT_RECORDED['en-in-clean']).toEqual({ errors: 6, wer: 0.1 })
    expect(ACCENT_ERROR_MARGIN).toBe(2)
    const french = clip('fr-ca-fast')
    const indian = clip('en-in-clean')
    expect(french.seconds).toBe(17.983)
    expect(indian.seconds).toBe(15.457)
    expect(french.reference.length).toBeGreaterThan(0)
    expect(indian.reference.length).toBeGreaterThan(0)
    expect(9 / french.refWords).toBeCloseTo(0.145, 2)
    expect(6 / indian.refWords).toBeCloseTo(0.1, 2)
    expect(judgeAccent('fr-ca-fast', 9, french.refWords).verdict).toBe('pass')
    expect(judgeAccent('en-in-clean', 6, indian.refWords).verdict).toBe('pass')
    expect(judgeAccent('fr-ca-fast', 9 + ACCENT_ERROR_MARGIN, french.refWords).verdict).toBe('pass')
    expect(judgeAccent('fr-ca-fast', 9 + ACCENT_ERROR_MARGIN + 1, french.refWords).verdict).toBe('fail')
    expect(judgeAccent('en-in-clean', 7, indian.refWords).verdict).toBe('pass')
    expect(judgeAccent('en-in-clean', 6 + ACCENT_ERROR_MARGIN, indian.refWords).reason).toContain('WER')
    expect(judgeAccent('en-in-clean', 6 + ACCENT_ERROR_MARGIN + 1, indian.refWords).verdict).toBe('fail')
  })

  it('rejects an unknown clip, an empty reference, and a malformed error count', () => {
    expect(judgeAccent('en-us-clean', 0, 40).reason).toBe('unknown clip')
    expect(judgeAccent('fr-ca-fast', 0, 0).reason).toBe('reference unread')
    expect(judgeAccent('fr-ca-fast', -1, 62).reason).toBe('errors unread')
    expect(judgeAccent('fr-ca-fast', 1.5, 62).verdict).toBe('fail')
    expect(judgeAccent('en-in-clean', Number.NaN, 60).verdict).toBe('fail')
    expect(judgeAccent('', 0, 10).verdict).toBe('fail')
  })
})
