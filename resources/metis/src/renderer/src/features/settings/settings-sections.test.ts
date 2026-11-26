import { describe, expect, it } from 'vitest'
import { SETTINGS_SECTIONS, settingsSectionFor, settingsSectionLabel, type SettingsTabId } from './settings-sections'

// Feature 003 US4 (owner 2026-11-19): Settings opens on five everyday sections plus Advanced; nothing is lost.
describe('settings sections', () => {
  it('shows Account & AI, Meetings & audio, Appearance, Privacy, About, then Advanced', () => {
    expect(SETTINGS_SECTIONS.map((s) => s.label)).toEqual(['Account & AI', 'Meetings & audio', 'Appearance', 'Privacy', 'About', 'Advanced'])
  })

  it('every older tab still opens a section that shows its content', () => {
    const all: SettingsTabId[] = ['account', 'ai', 'personalize', 'audio', 'privacy', 'meetings', 'intelligence', 'about', 'calendar', 'profile']
    const visible = new Set(SETTINGS_SECTIONS.map((s) => s.id))
    for (const tab of all) expect(visible.has(settingsSectionFor(tab)), tab).toBe(true)
    expect(settingsSectionFor('audio')).toBe('meetings')
    expect(settingsSectionFor('calendar')).toBe('meetings')
    expect(settingsSectionFor('profile')).toBe('about')
    expect(settingsSectionFor('intelligence')).toBe('ai')
  })

  it('technical AI settings live under Advanced', () => {
    expect(settingsSectionLabel('ai')).toBe('Advanced')
    expect(settingsSectionLabel('intelligence')).toBe('Advanced')
    expect(settingsSectionLabel('audio')).toBe('Meetings & audio')
  })
})
