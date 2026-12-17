import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SETTINGS_TAB,
  TABS,
  resolveSettingsTab,
  searchSettingsTabs,
  visibleSettingsTabs
} from './settings-tabs'

describe('Settings tabs', () => {
  it('puts the basics first, then the Advanced group, in order (SETFOCUS AC-1)', () => {
    expect(TABS.map((t) => [t.group, t.label])).toEqual([
      ['basics', 'Meetings'],
      ['basics', 'Language'],
      ['basics', 'Privacy'],
      ['basics', 'Account'],
      ['advanced', 'Appearance'],
      ['advanced', 'Live assistance'],
      ['advanced', 'AI Models'],
      ['advanced', 'Speech & dictation'],
      ['advanced', 'Connections'],
      ['advanced', 'Intelligence'],
      ['advanced', 'Shortcuts'],
      ['advanced', 'About']
    ])
    expect(TABS.map((t) => t.id)).toEqual([
      'meetings',
      'language',
      'privacy',
      'profile',
      'personalize',
      'modes',
      'ai',
      'audio',
      'connections',
      'intelligence',
      'shortcuts',
      'about'
    ])
  })

  it('opens on Meetings when no pane is saved', () => {
    expect(DEFAULT_SETTINGS_TAB).toBe('meetings')
  })

  it('maps legacy tab ids to their active sections and drops unknown ids (SETFOCUS AC-5)', () => {
    expect(resolveSettingsTab('calendar')).toBe('meetings')
    expect(resolveSettingsTab('coach')).toBe('modes')
    for (const id of [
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
      'about',
      'language'
    ]) {
      expect(resolveSettingsTab(id), id).toBe(id)
    }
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

  it('what Métis records lives under Meetings now', () => {
    for (const term of ['listen to', 'microphone', 'in meetings', 'quiet mode', 'auto-answer']) {
      expect(
        searchSettingsTabs(term).map((t) => t.id),
        term
      ).toContain('meetings')
    }
  })

  it('every language choice lands on Language', () => {
    for (const term of ['spoken language', 'write answers in', 'write meeting summaries in', 'live translation']) {
      expect(
        searchSettingsTabs(term).map((t) => t.id),
        term
      ).toContain('language')
    }
    expect(searchSettingsTabs('saved summary').map((t) => t.id)).toEqual(['language'])
  })

  it('sounds and effects land on Appearance, custom instructions on AI Models', () => {
    for (const term of ['sound cues', 'interface sounds', 'rainbow ring']) {
      expect(
        searchSettingsTabs(term).map((t) => t.id),
        term
      ).toContain('personalize')
    }
    expect(searchSettingsTabs('custom instructions').map((t) => t.id)).toEqual(['ai'])
    expect(searchSettingsTabs('company ai').map((t) => t.id)).toContain('ai')
  })

  it('coach and mode search terms land on Live assistance', () => {
    for (const term of [
      'coach',
      'live tips',
      'right edge',
      'talk share',
      'modes',
      'company intel',
      'live assistance'
    ]) {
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
    expect(searchSettingsTabs('your name').map((t) => t.id)).toContain('profile')
    expect(searchSettingsTabs('sales and interview profile').map((t) => t.id)).toEqual(['profile'])
  })

  it('the administrator switch is found under About', () => {
    expect(searchSettingsTabs('administrator settings').map((t) => t.id)).toEqual(['about'])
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

describe('Settings focus: the Advanced group', () => {
  const ids = (tabs: { id: string }[]): string[] => tabs.map((t) => t.id)
  const BASICS = ['meetings', 'language', 'privacy', 'profile']

  it('closed: only the basics are listed (SETFOCUS AC-1)', () => {
    expect(ids(visibleSettingsTabs({ advancedOpen: false, activeTab: 'meetings', matchIds: [] }))).toEqual(BASICS)
  })

  it('open: every section is listed in order', () => {
    expect(ids(visibleSettingsTabs({ advancedOpen: true, activeTab: 'meetings', matchIds: [] }))).toEqual(
      TABS.map((t) => t.id)
    )
  })

  it('closed, but an Advanced section is open: that one section stays listed so it never disappears', () => {
    expect(ids(visibleSettingsTabs({ advancedOpen: false, activeTab: 'audio', matchIds: [] }))).toEqual([
      ...BASICS,
      'audio'
    ])
  })

  it('closed, while searching: Advanced sections that match are listed (SETFOCUS AC-2)', () => {
    const matchIds = searchSettingsTabs('dictation').map((t) => t.id)
    expect(matchIds).toEqual(['audio'])
    expect(ids(visibleSettingsTabs({ advancedOpen: false, activeTab: 'meetings', matchIds }))).toEqual([
      ...BASICS,
      'audio'
    ])
  })
})
