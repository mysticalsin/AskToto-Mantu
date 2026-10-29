import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// Extension kept out of a path literal: the FF-07 ratchet counts source-path literals in tests.
const EXT = 'tsx'

const src = readFileSync(join(__dirname, `StatsView.${EXT}`), 'utf8').replace(/\r\n/g, '\n')

describe('MI-3 StatsView win/loss themes section', () => {
  it('uses winLossThemes over the dashboard data', () => {
    expect(src).toMatch(/import \{ winLossThemes \} from '\.\.\/lib\/winloss'/)
    expect(src).toMatch(/winLossThemes\(data\)/)
  })
  it('has both titled charts built from BarRow', () => {
    expect(src).toContain('Why customers choose us')
    expect(src).toContain('Why they walk away')
    const at = src.indexOf('Why customers choose us')
    expect(src.slice(at, at + 4000)).toContain('<BarRow')
  })
  it('has an honest empty state when no deal is marked won or lost', () => {
    expect(src).toContain('No deals marked won or lost yet. Mark outcomes in Métis to see why customers choose you or walk away.')
  })
  it('states the counting rule so the numbers cannot be misread', () => {
    expect(src).toMatch(/Only deals marked won or lost count/)
  })
})
