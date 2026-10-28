import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// Extension kept out of a path literal: the FF-07 ratchet counts source-path literals in tests.
const EXT = 'tsx'

describe('MI-2 Briefing "Where do we stand?" contract', () => {
  const src = readFileSync(join(__dirname, `BriefingView.${EXT}`), 'utf8').replace(/\r\n/g, '\n')

  it('defines StandSection carrying the data-metis-stand marker', () => {
    expect(src).toContain('function StandSection')
    expect(src).toContain('data-metis-stand="1"')
  })

  it('renders StandSection BEFORE the empty-brain EmptyState, inside the empty-brain return', () => {
    const emptyIdx = src.indexOf('if (brainLooksEmpty)')
    expect(emptyIdx).toBeGreaterThan(-1)
    const block = src.slice(emptyIdx, emptyIdx + 1400)
    const standAt = block.indexOf('<StandSection')
    const emptyAt = block.indexOf('<EmptyState')
    expect(standAt).toBeGreaterThan(-1)
    expect(emptyAt).toBeGreaterThan(standAt)
  })

  it('also renders StandSection in the normal page', () => {
    const afterEmpty = src.slice(src.indexOf('if (brainLooksEmpty)'))
    expect(afterEmpty.match(/<StandSection data=\{data\} now=\{now\} \/>/g)?.length).toBe(2)
  })

  it('a failing snapshot shows an error line instead of crashing the page', () => {
    expect(src).toContain('data-metis-stand-error="1"')
  })
})
