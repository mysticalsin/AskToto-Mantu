import { describe, expect, it } from 'vitest'
import { TABS, resolveSettingsTab, searchSettingsTabs } from './settings-tabs'

describe('Settings tabs', () => {
  it('regroups Settings into 5 clean tabs in order', () => {
    expect(TABS.map((t) => t.label)).toEqual(['General', 'AI & Connections', 'Speech & Meetings', 'Privacy', 'About'])
    expect(TABS.map((t) => t.id)).toEqual(['personalize', 'ai', 'audio', 'privacy', 'about'])
  })

  it('maps legacy tab ids to their merged 5-tab homes and drops unknown ids', () => {
    expect(resolveSettingsTab('calendar')).toBe('audio')
    expect(resolveSettingsTab('meetings')).toBe('audio')
    expect(resolveSettingsTab('coach')).toBe('audio')
    expect(resolveSettingsTab('intelligence')).toBe('ai')
    expect(resolveSettingsTab('profile')).toBe('personalize')
    expect(resolveSettingsTab('personalize')).toBe('personalize')
    expect(resolveSettingsTab('ai')).toBe('ai')
    expect(resolveSettingsTab('audio')).toBe('audio')
    expect(resolveSettingsTab('privacy')).toBe('privacy')
    expect(resolveSettingsTab('about')).toBe('about')
    expect(resolveSettingsTab('nope')).toBeNull()
    expect(resolveSettingsTab(null)).toBeNull()
    expect(resolveSettingsTab(undefined)).toBeNull()
  })

  it('calendar and meetings search terms land on Speech & Meetings', () => {
    for (const term of ['outlook', "today's agenda", 'calendar', 'notifications']) {
      expect(searchSettingsTabs(term)[0]?.id, term).toBe('audio')
    }
    expect(searchSettingsTabs('microsoft').map((t) => t.id)).toContain('audio')
  })

  it('coach search terms land on Speech & Meetings', () => {
    for (const term of ['coach', 'live tips', 'right edge', 'talk share']) {
      expect(
        searchSettingsTabs(term).map((t) => t.id),
        term
      ).toContain('audio')
    }
  })

  it('microsoft account search opens General, where account and identity live', () => {
    expect(searchSettingsTabs('microsoft account').map((t) => t.id)).toEqual(['personalize'])
    expect(searchSettingsTabs('Account').map((t) => t.id)).toContain('personalize')
  })

  it('finds AI & Connections for your account and Speech & Meetings for microsoft calendar', () => {
    expect(searchSettingsTabs('your account').map((t) => t.id)).toContain('ai')
    expect(searchSettingsTabs('microsoft').map((t) => t.id)).toContain('audio')
  })

  it('does not offer a removed Other providers search', () => {
    const ai = TABS.find((t) => t.id === 'ai')
    expect(ai?.keywords).not.toContain('other providers')
    expect(searchSettingsTabs('other providers')).toEqual([])
    expect(searchSettingsTabs('Cloudflare · AI Gateway').map((t) => t.id)).toContain('ai')
  })
})
