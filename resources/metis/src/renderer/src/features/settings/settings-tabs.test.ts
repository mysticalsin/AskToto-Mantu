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
      'Connections',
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

  it('connection searches land on Connections and not on Brain or Coach', () => {
    for (const term of ['spotlight', 'clickup', 'mcp']) {
      expect(searchSettingsTabs(term).map((t) => t.id), term).toEqual(['connections'])
    }
    for (const term of ['polo pre-sales', 'plane', 'microsoft 365', 'custom server', 'spotlight ref', 'dust']) {
      const hits = searchSettingsTabs(term).map((t) => t.id)
      expect(hits, term).toContain('connections')
      expect(hits, term).not.toContain('intelligence')
      expect(hits, term).not.toContain('coach')
    }
    expect(resolveSettingsTab('connections')).toBe('connections')
  })
})
