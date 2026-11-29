import { describe, expect, it } from 'vitest'
import { TABS, resolveSettingsTab, searchSettingsTabs } from './settings-tabs'

describe('Settings tabs', () => {
  it('tab order puts Coach right after Brain', () => {
    expect(TABS.map((t) => t.label)).toEqual([
      'Modes & Display',
      'AI',
      'Speech',
      'Meetings',
      'Brain',
      'Coach',
      'Privacy',
      'Identity',
      'About'
    ])
  })

  it('there is one Meetings tab and no Calendar tab', () => {
    expect(TABS.filter((t) => t.label === 'Calendar')).toHaveLength(0)
    expect(TABS.filter((t) => t.label === 'Meetings')).toHaveLength(1)
  })

  it('an old calendar link opens Meetings', () => {
    expect(resolveSettingsTab('calendar')).toBe('meetings')
    expect(resolveSettingsTab('coach')).toBe('coach')
    expect(resolveSettingsTab('nope')).toBeNull()
    expect(resolveSettingsTab(null)).toBeNull()
    expect(resolveSettingsTab(undefined)).toBeNull()
  })

  it('calendar search terms land on Meetings', () => {
    for (const term of ['outlook', 'microsoft', "today's agenda", 'calendar', 'notifications']) {
      expect(searchSettingsTabs(term)[0]?.id, term).toBe('meetings')
    }
  })

  it('coach search terms land on Coach', () => {
    for (const term of ['coach', 'live tips', 'right edge', 'talk share']) {
      expect(
        searchSettingsTabs(term).map((t) => t.id),
        term
      ).toContain('coach')
    }
  })

  it('microsoft account search opens Identity, the Settings account surface', () => {
    expect(searchSettingsTabs('microsoft account').map((t) => t.id)).toEqual(['profile'])
    expect(searchSettingsTabs('Account').map((t) => t.id)).toContain('profile')
  })

  it('finds the AI account card without taking the Meetings microsoft search', () => {
    expect(searchSettingsTabs('your account').map((t) => t.id)).toContain('ai')
    expect(searchSettingsTabs('microsoft')[0]?.id).toBe('meetings')
  })

  it('does not offer a removed Other providers search', () => {
    const ai = TABS.find((t) => t.id === 'ai')
    expect(ai?.keywords).not.toContain('other providers')
    expect(searchSettingsTabs('other providers')).toEqual([])
    expect(searchSettingsTabs('Cloudflare · AI Gateway').map((t) => t.id)).toContain('ai')
  })
})
