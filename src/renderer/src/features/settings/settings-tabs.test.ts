import { describe, expect, it } from 'vitest'
import { TABS, resolveSettingsTab, searchSettingsTabs } from './settings-tabs'

describe('Settings tabs', () => {
  it('organizes Settings into 11 focused sidebar sections in order', () => {
    expect(TABS.map((t) => t.label)).toEqual([
      'General',
      'Account',
      'Modes & Coach',
      'AI Models',
      'Connections',
      'Intelligence',
      'Speech & Audio',
      'Meetings',
      'Shortcuts',
      'Privacy',
      'About'
    ])
    expect(TABS.map((t) => t.id)).toEqual([
      'personalize',
      'profile',
      'modes',
      'ai',
      'connections',
      'intelligence',
      'audio',
      'meetings',
      'shortcuts',
      'privacy',
      'about'
    ])
  })

  it('maps legacy tab ids to their active sections and drops unknown ids', () => {
    expect(resolveSettingsTab('calendar')).toBe('meetings')
    expect(resolveSettingsTab('coach')).toBe('modes')
    expect(resolveSettingsTab('personalize')).toBe('personalize')
    expect(resolveSettingsTab('profile')).toBe('profile')
    expect(resolveSettingsTab('modes')).toBe('modes')
    expect(resolveSettingsTab('ai')).toBe('ai')
    expect(resolveSettingsTab('connections')).toBe('connections')
    expect(resolveSettingsTab('intelligence')).toBe('intelligence')
    expect(resolveSettingsTab('audio')).toBe('audio')
    expect(resolveSettingsTab('meetings')).toBe('meetings')
    expect(resolveSettingsTab('shortcuts')).toBe('shortcuts')
    expect(resolveSettingsTab('privacy')).toBe('privacy')
    expect(resolveSettingsTab('about')).toBe('about')
    expect(resolveSettingsTab('nope')).toBeNull()
    expect(resolveSettingsTab(null)).toBeNull()
    expect(resolveSettingsTab(undefined)).toBeNull()
  })

  it('calendar and meetings search terms land on Meetings', () => {
    for (const term of ['outlook', "today's agenda", 'calendar', 'notifications']) {
      expect(searchSettingsTabs(term)[0]?.id, term).toBe('meetings')
    }
    expect(searchSettingsTabs('microsoft').map((t) => t.id)).toContain('meetings')
  })

  it('coach and mode search terms land on Modes & Coach', () => {
    for (const term of ['coach', 'live tips', 'right edge', 'talk share', 'modes', 'company intel']) {
      expect(
        searchSettingsTabs(term).map((t) => t.id),
        term
      ).toContain('modes')
    }
  })

  it('account and identity search terms land on Account', () => {
    expect(searchSettingsTabs('microsoft account').map((t) => t.id)).toEqual(['profile'])
    expect(searchSettingsTabs('Account').map((t) => t.id)).toContain('profile')
    expect(searchSettingsTabs('member pass').map((t) => t.id)).toEqual(['profile'])
  })

  it('routes AI Models, Connections, Intelligence, and Shortcuts searches to their dedicated sections', () => {
    expect(searchSettingsTabs('your account').map((t) => t.id)).toContain('ai')
    expect(searchSettingsTabs('your coding level').map((t) => t.id)).toEqual(['ai'])
    expect(searchSettingsTabs('pipedream').map((t) => t.id)).toEqual(['connections'])
    for (const term of ['power & integrations', 'local ai tools', 'webhooks', 'phone companion', 'qr']) {
      expect(
        searchSettingsTabs(term).map((t) => t.id),
        term
      ).toContain('connections')
    }
    expect(searchSettingsTabs('knowledge graph').map((t) => t.id)).toEqual(['intelligence'])
    for (const term of ['keyboard shortcuts', 'quick commands', 'command palette', 'commands']) {
      expect(
        searchSettingsTabs(term).map((t) => t.id),
        term
      ).toContain('shortcuts')
    }
  })

  it('does not offer a removed Other providers search or retired connectors', () => {
    const ai = TABS.find((t) => t.id === 'ai')
    expect(ai?.keywords).not.toContain('other providers')
    expect(searchSettingsTabs('other providers')).toEqual([])
    expect(searchSettingsTabs('Cloudflare · AI Gateway').map((t) => t.id)).toContain('ai')
    for (const tab of TABS) {
      expect(tab.keywords, tab.id).not.toEqual(expect.arrayContaining(['plane', 'clickup']))
    }
  })
})
