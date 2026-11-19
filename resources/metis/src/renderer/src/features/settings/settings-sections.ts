/**
 * Settings sections a person sees (feature 003, US4, owner 2026-11-19): five everyday sections in plain words, then
 * Advanced. The older tab ids stay valid everywhere (deep links, managed config, search, last-open pane) and open the
 * section that now holds their content.
 */
export type SettingsTabId =
  | 'account'
  | 'ai'
  | 'personalize'
  | 'audio'
  | 'privacy'
  | 'meetings'
  | 'intelligence'
  | 'about'
  | 'calendar'
  | 'profile'

export type SettingsSectionId = 'account' | 'meetings' | 'personalize' | 'privacy' | 'about' | 'ai'

export const SETTINGS_SECTIONS: ReadonlyArray<{ id: SettingsSectionId; label: string }> = [
  { id: 'account', label: 'Account & AI' },
  { id: 'meetings', label: 'Meetings & audio' },
  { id: 'personalize', label: 'Appearance' },
  { id: 'privacy', label: 'Privacy' },
  { id: 'about', label: 'About' },
  { id: 'ai', label: 'Advanced' }
]

/** The section that shows a tab's content. */
export function settingsSectionFor(tab: SettingsTabId): SettingsSectionId {
  switch (tab) {
    case 'audio':
    case 'calendar':
      return 'meetings'
    case 'profile':
      return 'about'
    case 'intelligence':
      return 'ai'
    default:
      return tab
  }
}

/** The label of the section that shows a tab's content (for search results). */
export function settingsSectionLabel(tab: SettingsTabId): string {
  const id = settingsSectionFor(tab)
  return SETTINGS_SECTIONS.find((s) => s.id === id)?.label ?? id
}
