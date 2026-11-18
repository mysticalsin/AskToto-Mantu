import { describe, expect, it } from 'vitest'
import { searchSettingsTabs } from './SettingsRoot'
import { soleMatchId } from './settings-search'

describe('Settings search jumps when one tab matches (PE-7)', () => {
  it('opens Calendar for "calendar" without needing Enter', () => {
    expect(soleMatchId(searchSettingsTabs('calendar'))).toBe('calendar')
  })

  it('does not jump when several tabs match, or none', () => {
    expect(searchSettingsTabs('a').length).toBeGreaterThan(1)
    expect(soleMatchId(searchSettingsTabs('a'))).toBeNull()
    expect(soleMatchId(searchSettingsTabs('zzz-not-a-real-setting'))).toBeNull()
    expect(soleMatchId(searchSettingsTabs(''))).toBeNull()
  })
})
