import { describe, expect, it } from 'vitest'
import { brainSettingsLine, healthStatusLine } from './brain-structure'

describe('brainSettingsLine', () => {
  it('keeps a healthy brain with meetings as organized', () => {
    expect(healthStatusLine(0)).toBe('Organized')
    expect(brainSettingsLine({ meetings: 2, line: 'Organized', itemCount: 0 })).toBe('Organized')
  })

  it('does not call an empty meeting list organized', () => {
    expect(brainSettingsLine({ meetings: 0, line: 'Organized', itemCount: 0 })).toBe(
      'Nothing to organize yet.'
    )
  })

  it('waits while the meeting list is unknown', () => {
    expect(brainSettingsLine({ meetings: null, line: 'Organized', itemCount: 0 })).toBe(
      'Checking the brain.'
    )
  })

  it('keeps a real health line', () => {
    expect(brainSettingsLine({ meetings: 0, line: '2 items need a look', itemCount: 2 })).toBe(
      '2 items need a look'
    )
    expect(brainSettingsLine({ meetings: 0, line: 'Waiting for cloud sync.', itemCount: 0 })).toBe(
      'Waiting for cloud sync.'
    )
  })
})