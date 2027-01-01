import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import { PACE_NOTICE } from '../../components/PaceNotice'
import { DICTATION_COPY } from './dictation-section-model'
import { MEETING_AUDIO_COPY } from './MeetingAudioSection'
import { PROACTIVE_CONTROLS_COPY } from './ProactiveControlsSection'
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

  it('is where the notice for a slow computer sends people: the page with the speech models', () => {
    const page = TABS.find((tab) => tab.keywords.includes('speech on this computer'))!
    expect(PACE_NOTICE).toContain(`in Settings, ${page.label}.`)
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
    expect(searchSettingsTabs('company ai')).toEqual([])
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
    for (const term of ['power & integrations', 'local ai tools', 'phone companion', 'qr']) {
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
    expect(searchSettingsTabs('Cloudflare · AI Gateway')).toEqual([])
    expect(searchSettingsTabs('free backup')).toEqual([])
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

/** Every section title in Settings and the page or pages that show it. */
const SECTION_PAGES: Record<string, string[]> = {
  'AI from your CLI': ['ai'],
  'API keys': ['ai'],
  Account: ['profile'],
  'Administrator settings': ['about'],
  Appearance: ['personalize'],
  'Background observation': ['privacy'],
  'Backups & limits': ['ai'],
  Brain: ['intelligence'],
  'Brain consolidation': ['intelligence'],
  'Call detection & smart stop': ['meetings'],
  Connections: ['connections', 'modes'],
  'Context documents': ['modes'],
  'Conversation memory': ['privacy'],
  'Custom MCP servers': ['connections'],
  'Custom instructions': ['ai'],
  'Danger zone': ['meetings'],
  'Data handling': ['privacy'],
  Diagnostics: ['privacy'],
  'Export or erase': ['meetings'],
  'In meetings': ['meetings'],
  'Keyboard shortcuts': ['shortcuts'],
  'Knowledge graph': ['intelligence'],
  Language: ['language'],
  'Listen to': ['meetings'],
  'Local AI Tools (MCP Server)': ['connections'],
  'Mantu Intelligence': ['intelligence'],
  'Meeting Prep 360 (Monid.ai)': ['modes'],
  'Meetings & follow-up': ['intelligence'],
  'Meetings & transcripts': ['meetings'],
  'Microsoft / Outlook': ['meetings'],
  Modes: ['modes'],
  Notifications: ['meetings'],
  'Operator-managed connections': ['connections'],
  'Organisation reporting': ['privacy'],
  Permissions: ['privacy'],
  'Phone Companion (Wi-Fi QR)': ['connections'],
  'Published wiki (Dust-readable)': ['intelligence'],
  'Quick commands': ['shortcuts'],
  'Recap templates': ['meetings'],
  'Recording consent': ['privacy'],
  'Screen access': ['privacy'],
  'Screen capture': ['privacy'],
  'Sensitive data': ['privacy'],
  'Sounds & effects': ['personalize'],
  'Speaker identification': ['ai'],
  'Speech engine': ['audio'],
  Thanks: ['about'],
  'Thinking mode': ['ai'],
  'Time saved': ['intelligence'],
  "Today's agenda": ['meetings'],
  Updates: ['about'],
  Usage: ['privacy', 'about'],
  'Vocabulary corrections': ['audio'],
  'Why “Métis”': ['about'],
  'Your account': ['ai'],
  'Your coding level': ['ai'],
  'Your name and profile': ['profile'],
  // Titles the cards take from a copy table.
  [DICTATION_COPY.title]: ['audio'],
  [MEETING_AUDIO_COPY.title]: ['privacy'],
  [PROACTIVE_CONTROLS_COPY.title]: ['meetings'],
  [LIVE_COACH_COPY.settings.title]: ['modes'],
  [LIVE_COACH_COPY.intel.title]: ['modes'],
  'Dust CLI · Your agents': ['ai']
}

/** What a person would type for the usual actions, and the page that does it. */
const ACTIONS: Array<[string, string]> = [
  ['import existing history', 'meetings'],
  ['delete everything', 'meetings'],
  ['export my data', 'meetings'],
  ['erase my métis data', 'meetings'],
  ['auto-delete', 'meetings'],
  ['resume', 'profile'],
  ['cv', 'profile'],
  ['job description', 'profile'],
  ['sign out', 'profile'],
  ['replay onboarding', 'profile'],
  ['check screen capture', 'privacy'],
  ['export diagnostics bundle', 'privacy'],
  ['report a problem', 'about'],
  ['suggest a feature', 'about']
]

/** The source of every settings card, by the name of its component. */
const CARDS = new Map(
  readdirSync(__dirname)
    .filter((name) => /(?<!\.test)\.tsx$/.test(name))
    .map((name) => [name.slice(0, name.indexOf('.')), readFileSync(join(__dirname, name), 'utf8')])
)

describe('Settings search finds what is on the pages', () => {
  const pages = (query: string): string[] => searchSettingsTabs(query).map((t) => t.id)

  it('knows the page of every section title written in a settings card', () => {
    const titles = [...CARDS.values()]
      .flatMap((source) => [...source.matchAll(/<Section\s+title="([^"]+)"/g)])
      .map((match) => match[1])
    expect(titles.length).toBeGreaterThan(40)
    expect(titles.filter((title) => !(title in SECTION_PAGES))).toEqual([])
  })

  it('offers that page for each title', () => {
    const missed = Object.entries(SECTION_PAGES).flatMap(([title, ids]) =>
      ids.filter((id) => !pages(title).includes(id as never)).map((id) => `${title} -> ${id}`)
    )
    expect(missed).toEqual([])
  })

  it('offers the page for the usual actions', () => {
    const missed = ACTIONS.filter(([query, id]) => !pages(query).includes(id as never)).map(([query]) => query)
    expect(missed).toEqual([])
  })
})

/** The files that draw each page. A file whose sections belong to different pages is listed in BY_SECTION. */
const PAGE_FILES: Record<string, string> = {
  meetings: 'MeetingsTab CalendarTab MeetingsSmartSection DangerZoneSection DataRightsSection ProactiveControlsSection',
  language: 'LanguageSettings',
  privacy:
    'PrivacyObservationSections MeetingAudioSection SensitiveDataSection PermissionsSection OperatorReportingSection',
  profile: 'MicrosoftAccountSection',
  personalize: 'ShowOnDisplay',
  modes: 'PersonalizeModes CoachSourcesSection CompanyIntelSection MonidPrepSection',
  ai: 'AiSection AccountSection ApiKeyOne DustSetup CodingLevelSetting CustomInstructionsSection',
  audio:
    'DictationSection SmartDictationPanel IndicatorGallery SpeechPackSection OptionalComponentsSection ' +
    'SpeechModelCards SpeechModelCatalog SpeechBackupStatus CloudSpeechSection WhisperQualityRow',
  connections: 'BrainConnectionsSection LocalToolsSection CustomMcpSection PipedreamConnectionCard ProductConnections',
  intelligence: 'TimeSavedSettings',
  shortcuts: 'CommandsSection',
  about: 'AboutTab DiagnosticsSection AdminSettingsToggle'
}

const BY_SECTION: Record<string, Record<string, string>> = {
  AudioTab: {
    'Speech engine': 'audio',
    'Listen to': 'meetings',
    'In meetings': 'meetings',
    'Sounds & effects': 'personalize',
    'Vocabulary corrections': 'audio'
  },
  IntelligenceTab: {
    Brain: 'intelligence',
    'Mantu Intelligence': 'intelligence',
    'Meetings & follow-up': 'intelligence',
    'Brain consolidation': 'intelligence',
    'Published wiki (Dust-readable)': 'intelligence',
    'Power & integrations': 'connections',
    'Operator-managed connections': 'connections',
    'Knowledge graph': 'intelligence'
  },
  SupportBundleSection: { Diagnostics: 'privacy', Updates: 'about' }
}

/** Names on screen that are not a literal `title` or `label` in the page's source. */
const OTHER_NAMES: Record<string, string[]> = {
  meetings: [PROACTIVE_CONTROLS_COPY.title],
  language: ['Live translation'],
  privacy: [MEETING_AUDIO_COPY.toggle, 'Private View', 'Hide from screen capture'],
  personalize: ['How Métis rests', 'Minimized bar look', 'Hidden mode glow'],
  modes: [LIVE_COACH_COPY.sources.switchLabel, LIVE_COACH_COPY.intel.switchLabel],
  audio: [
    DICTATION_COPY.toggleLabel,
    DICTATION_COPY.chordLabel,
    DICTATION_COPY.toggleModeLabel,
    DICTATION_COPY.keepWarmLabel,
    DICTATION_COPY.soundsLabel,
    DICTATION_COPY.rememberLabel,
    DICTATION_COPY.insertLabel,
    DICTATION_COPY.testLabel,
    'Voice insights'
  ],
  about: ['Report a problem or suggest a feature']
}

// Three shapes: a named component, a heading, and a row title drawn with a plain element in the medium or bold weight.
const NAMED =
  /<(Section|ExpandableSection|ToggleRow|WorkflowSwitchRow|Toggle|LanguageSelect)\b(?:(?!\/?>\s*\n|<[A-Z])[\s\S])*?\b(?:title|label)="([^"]+)"|<(h[2-4])\b[^>]*>\s*([^<>{}]+?)\s*<\/h[2-4]>|<(div|span|p|label|summary)\b[^<]*?\bfont-(?:medium|semibold)\b[^<]*?>\s*([^<>{}]+?)\s*<\/\5>/g

/** Drawn like a row title, but a state, a badge or a message: not something a person searches for. */
const NOT_A_NAME = new Set([
  'Μῆτις · Greek Mythology',
  'In use',
  'Device default',
  'Works ✓',
  'Waiting for you to finish in your browser…',
  'Settings',
  'Managed by your organization',
  'Needs endpoint',
  'Not configured: no Operator is connected, so nothing is reported.',
  'Review this optional install'
])

function namesIn(source: string): { tag: string; name: string }[] {
  return [...source.matchAll(NAMED)]
    .map((m) => ({
      tag: m[1] ?? m[3] ?? m[5],
      name: (m[2] ?? m[4] ?? m[6]).replace(/\s+/g, ' ').replace(/&amp;/g, '&')
    }))
    .filter(({ name }) => !NOT_A_NAME.has(name))
}

function namesByPage(): [string, string][] {
  const read = (card: string): string => {
    const source = CARDS.get(card)
    if (source === undefined) throw new Error(`no settings card is named ${card}`)
    return source
  }
  const out: [string, string][] = []
  for (const [page, files] of Object.entries(PAGE_FILES)) {
    for (const file of files.split(' ')) out.push(...namesIn(read(file)).map((n): [string, string] => [page, n.name]))
  }
  for (const [file, sections] of Object.entries(BY_SECTION)) {
    let page = ''
    for (const { tag, name } of namesIn(read(file))) {
      if (tag.endsWith('Section')) page = sections[name] ?? `unknown section ${name}`
      out.push([page, name])
    }
  }
  // SettingsRoot draws some pages itself, each after its `tab === '...' &&`.
  const parts = read('SettingsRoot').split(/\btab === '(\w+)' && /)
  for (let i = 1; i < parts.length; i += 2) {
    out.push(...namesIn(parts[i + 1]).map((n): [string, string] => [parts[i], n.name]))
  }
  for (const [page, names] of Object.entries(OTHER_NAMES)) out.push(...names.map((n): [string, string] => [page, n]))
  return out
}

describe('Settings search finds a control by the name on the screen', () => {
  const pages = (query: string): string[] => searchSettingsTabs(query).map((t) => t.id)

  it('offers the page of every section, row and switch name in the pages source', () => {
    const names = namesByPage()
    expect(names.length).toBeGreaterThan(120)
    const missed = names.filter(([page, name]) => !pages(name).includes(page as never))
    expect(missed.map(([page, name]) => `${page}: ${name}`)).toEqual([])
  })

  it('offers the page for common words about something that exists', () => {
    const words: [string, string][] = [
      ['dark', 'personalize'],
      ['theme', 'personalize'],
      ['reminder', 'privacy'],
      ['support bundle', 'privacy'],
      ['audit log', 'privacy']
    ]
    expect(words.filter(([word, page]) => !pages(word).includes(page as never)).map(([word]) => word)).toEqual([])
  })
})

describe('searching for screen reading', () => {
  it('finds the pages whose switches let Métis read the screen', () => {
    expect(searchSettingsTabs('screen reading').map((tab) => tab.id)).toEqual(['meetings', 'privacy'])
  })
})
