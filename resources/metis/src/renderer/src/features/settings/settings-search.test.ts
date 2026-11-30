import { describe, expect, it } from 'vitest'
import { searchSettingsTabs } from './SettingsRoot'
import { searchInput, soleMatchId } from './settings-search'

describe('Settings search jumps when one tab matches (PE-7)', () => {
  it('opens Speech & Meetings for "calendar" without needing Enter (Calendar lives there)', () => {
    expect(soleMatchId(searchSettingsTabs('calendar'))).toBe('audio')
  })

  it('does not jump when several tabs match, or none', () => {
    expect(searchSettingsTabs('a').length).toBeGreaterThan(1)
    expect(soleMatchId(searchSettingsTabs('a'))).toBeNull()
    expect(soleMatchId(searchSettingsTabs('zzz-not-a-real-setting'))).toBeNull()
    expect(soleMatchId(searchSettingsTabs(''))).toBeNull()
  })

  it.each([
    ['calendar', 'audio'],
    ['privacy', 'privacy']
  ])('keeps every typed character of "%s" while the tab changes', (word, tab) => {
    let opened: string | null = null
    for (let i = 1; i <= word.length; i += 1) {
      const typed = word.slice(0, i)
      const next = searchInput(typed, searchSettingsTabs(typed))
      expect(next.query).toBe(typed)
      if (next.tab) opened = next.tab
    }
    expect(opened).toBe(tab)
  })
})
