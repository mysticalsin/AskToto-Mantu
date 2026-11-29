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
    for (const term of ['outlook', 'microsoft', "today's agenda", 'calendar', 'notifications', 'login']) {
      expect(searchSettingsTabs(term)[0]?.id, term).toBe('meetings')
    }
  })

  it('coach search terms land on Coach', () => {
    for (const term of ['coach', 'live coach', 'before a meeting', 'company intel', 'how often', 'gentle']) {
      expect(
        searchSettingsTabs(term).map((t) => t.id),
        term
      ).toContain('coach')
    }
    expect(searchSettingsTabs('company intel').map((t) => t.id)).toEqual(['coach'])
    expect(searchSettingsTabs('before a meeting').map((t) => t.id)).toEqual(['coach'])
    expect(searchSettingsTabs('external meetings').map((t) => t.id)).toEqual(['coach'])
    // These phrases are not on the Coach tab. Search must not open it for them.
    expect(searchSettingsTabs('live tips')).toEqual([])
    expect(searchSettingsTabs('métis coach')).toEqual([])
    expect(searchSettingsTabs('soniox')).toEqual([])
    expect(searchSettingsTabs('my words').map((t) => t.id)).toEqual(['audio'])
    expect(searchSettingsTabs('on-device speech model').map((t) => t.id)).toEqual(['audio'])
    expect(searchSettingsTabs('transcription engine').map((t) => t.id)).toEqual(['audio'])
    expect(searchSettingsTabs('right edge').map((t) => t.id)).toContain('personalize')
    expect(searchSettingsTabs('right edge').map((t) => t.id)).not.toContain('coach')
    expect(searchSettingsTabs('talk share').map((t) => t.id)).not.toContain('coach')
    expect(searchSettingsTabs('context documents').map((t) => t.id)).toContain('personalize')
    expect(searchSettingsTabs('above other windows').map((t) => t.id)).toContain('personalize')
    expect(searchSettingsTabs('taskbar').map((t) => t.id)).toEqual(['personalize'])
    expect(searchSettingsTabs('tap control').map((t) => t.id)).not.toContain('profile')
    expect(searchSettingsTabs('skill improvement').map((t) => t.id)).not.toContain('privacy')
    expect(searchSettingsTabs('your data').map((t) => t.id)).not.toContain('privacy')
    expect(searchSettingsTabs('Export or erase').map((t) => t.id)).toContain('meetings')
    expect(searchSettingsTabs('quiet').map((t) => t.id)).toEqual(['audio'])
    expect(searchSettingsTabs('spell').map((t) => t.id)).toEqual(['audio'])
    expect(searchSettingsTabs('chime').map((t) => t.id)).toEqual(['audio'])
    expect(searchSettingsTabs('encrypt').map((t) => t.id)).toEqual(['meetings'])
    expect(searchSettingsTabs('private view').map((t) => t.id)).toEqual(['privacy'])
    expect(searchSettingsTabs('screen reader').map((t) => t.id)).toEqual(['privacy'])
    expect(searchSettingsTabs('meeting alerts').map((t) => t.id)).toEqual(['meetings'])
    expect(searchSettingsTabs('auto record').map((t) => t.id)).toEqual(['meetings'])
    expect(searchSettingsTabs('teams').map((t) => t.id)).toEqual(['meetings'])
    expect(searchSettingsTabs('live transcript').map((t) => t.id)).toEqual(['audio'])
    expect(searchSettingsTabs('preload').map((t) => t.id)).toEqual(['audio'])
    expect(searchSettingsTabs('keep my chats').map((t) => t.id)).toEqual(['privacy'])
    expect(searchSettingsTabs('consent reminder').map((t) => t.id)).toEqual(['privacy'])
    expect(searchSettingsTabs('background').map((t) => t.id)).toEqual(['privacy'])
    expect(searchSettingsTabs('always keep').map((t) => t.id)).toEqual(['personalize'])
    expect(searchSettingsTabs('voiceprints')).toEqual([])
    expect(searchSettingsTabs('failover order')).toEqual([])
    expect(searchSettingsTabs('nvidia')).toEqual([])
    expect(searchSettingsTabs('speaker identification').map((t) => t.id)).toEqual(['ai'])
    expect(searchSettingsTabs('transcript source')).toEqual([])
    expect(searchSettingsTabs('nova')).toEqual([])
    expect(searchSettingsTabs('cloudflare account id').map((t) => t.id).sort()).toEqual(['ai', 'audio'])
    expect(searchSettingsTabs('diagnostics').map((t) => t.id)).toEqual(['privacy'])
    expect(searchSettingsTabs('servers you add').map((t) => t.id)).toEqual(['intelligence'])
    expect(searchSettingsTabs('suggestions').map((t) => t.id)).toEqual(expect.arrayContaining(['audio', 'intelligence']))
  })

  it('microsoft account search opens Identity, the Settings account surface', () => {
    expect(searchSettingsTabs('microsoft account').map((t) => t.id)).toEqual(['profile'])
    expect(searchSettingsTabs('Account').map((t) => t.id)).toContain('profile')
  })

  it('Identity is found by Dust and by today\'s agenda, after Meetings for the agenda', () => {
    expect(searchSettingsTabs("today's agenda").map((t) => t.id)).toEqual(['meetings', 'profile'])
    expect(searchSettingsTabs('Sign in to Dust').map((t) => t.id)).toContain('profile')
    expect(searchSettingsTabs('Dust').map((t) => t.id)).toContain('profile')
  })
})
