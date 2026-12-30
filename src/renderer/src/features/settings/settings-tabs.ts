import type { ComponentType } from 'react'
import {
  Calendar,
  Cpu,
  Info,
  Keyboard,
  Languages,
  Link2,
  Mic,
  Network,
  Settings2,
  ShieldCheck,
  User,
  Wand2,
  type LucideIcon
} from 'lucide-react'
import { AUDIO_CAPTURE_KEYWORDS, AUDIO_EFFECTS_KEYWORDS, AUDIO_ENGINE_KEYWORDS } from './audio-tab-keywords'

export type ActiveTabId =
  | 'language'
  | 'personalize'
  | 'profile'
  | 'modes'
  | 'ai'
  | 'connections'
  | 'intelligence'
  | 'audio'
  | 'meetings'
  | 'shortcuts'
  | 'privacy'
  | 'about'

/** Includes moved tab ids so legacy deep links and saved panes still typecheck and route via resolveSettingsTab. */
export type TabId = ActiveTabId | 'calendar' | 'coach'

/** Basics are always listed; Advanced sits in a group that is closed until opened (specs/006-settings-focus). */
export type SettingsTabGroup = 'basics' | 'advanced'

export interface SettingsTab {
  id: ActiveTabId
  label: string
  group: SettingsTabGroup
  icon: LucideIcon | ComponentType<{ size?: number }>
  keywords: string[]
}

// `keywords` seed the search field: each list covers the real card titles living under that tab
// (see the `<Section title=...>` calls), so a search never promises a match that is not there.
//
// INVARIANT: fuzzyIncludes(keyword, query) matches when a KEYWORD contains the typed query as a
// substring, so a name on screen is only findable if some keyword in its tab's list contains it
// verbatim. Whenever a section, row or switch is added or renamed under a tab, add that exact name
// to this tab's `keywords` too (settings-tabs.test.ts reads the names from the pages' source).
//
// Basics come first and are always listed; the Advanced group follows (specs/006-settings-focus/DESIGN.md).
export const TABS: SettingsTab[] = [
  {
    id: 'meetings',
    label: 'Meetings',
    group: 'basics',
    icon: Calendar,
    keywords: [
      'microsoft teams transcripts',
      'delete all my data',
      'preserved brain indexes',
      'encrypt transcripts at rest',
      'meeting alerts',
      'auto record meetings',
      'tell the teams meeting chat',
      'join the call as métis',
      'auto-detect calls',
      'smart auto-stop',
      'meetings',
      'notifications',
      'microsoft',
      'outlook',
      'microsoft / outlook',
      "today's agenda",
      'calendar',
      'sign in',
      'auto record',
      'meetings & transcripts',
      'folder',
      'team transcripts',
      'encrypt transcripts',
      'launch at login',
      'retention',
      'danger zone',
      'export or erase',
      'export',
      'erase',
      'delete',
      'ingest',
      'call detection & smart stop',
      'recap templates',
      'import existing history',
      'delete everything',
      'auto-delete meetings',
      'export my data',
      'erase my métis data',
      ...AUDIO_CAPTURE_KEYWORDS
    ]
  },
  {
    id: 'language',
    label: 'Language',
    group: 'basics',
    icon: Languages,
    keywords: [
      'language',
      'spoken language',
      'language spoken in your meetings',
      'write answers in',
      'write meeting summaries in',
      'summary language',
      'saved summary',
      'live answers',
      'live translation',
      'translate',
      'translation'
    ]
  },
  {
    id: 'privacy',
    label: 'Privacy',
    group: 'basics',
    icon: ShieldCheck,
    keywords: [
      'screen capture check',
      'legacy ingest secret',
      'hide from screen capture',
      'private view',
      'let métis see your screen on request',
      'carry context into follow-up questions',
      'keep my chats on this computer',
      'remember answers (0 llm tokens)',
      'i will inform participants before recording',
      'show the listening reminder',
      'keep meeting audio briefly to improve the transcript',
      'redact secrets before sending to ai',
      'support bundle',
      'audit log',
      'screen capture',
      'screen access',
      'screen reading',
      'background observation',
      'meeting audio',
      'conversation memory',
      'follow-up',
      'memory',
      'recording consent',
      'sensitive data',
      'redact',
      'permissions',
      'usage',
      'diagnostics',
      'organisation reporting',
      'Organisation reporting',
      'operator',
      'Operator',
      'operator url',
      'ingest secret',
      'data handling',
      'check screen capture',
      'export diagnostics bundle'
    ]
  },
  {
    id: 'profile',
    label: 'Account',
    group: 'basics',
    icon: User,
    keywords: [
      'your account',
      'account',
      'profile',
      'identity',
      'member pass',
      'member number',
      'serial',
      'install date',
      'about you',
      'microsoft account',
      'license',
      'replay onboarding',
      'sign out',
      'quit',
      'your name and profile',
      'your name',
      'sales and interview profile',
      'licence',
      'seat',
      'your role',
      'your company',
      'job description',
      'job you are interviewing for',
      'your background or cv',
      'resume'
    ]
  },
  {
    id: 'personalize',
    label: 'Appearance',
    group: 'advanced',
    icon: Settings2,
    keywords: [
      'keep métis above other windows',
      'hidden mode glow',
      'dark',
      'theme',
      'general',
      'appearance',
      'show métis on',
      'display',
      'monitor',
      'screen',
      'transparency',
      'opacity',
      'glass',
      'how métis rests',
      'minimized bar look',
      'always keep answers open',
      ...AUDIO_EFFECTS_KEYWORDS
    ]
  },
  {
    id: 'modes',
    label: 'Live assistance',
    group: 'advanced',
    icon: Wand2,
    keywords: [
      'prompt',
      'custom',
      'obsidian second brain vault folder (optional)',
      'test 360 attendee and company lookup',
      'enrich external pre-meeting recaps automatically',
      'feed second brain automatically after enrichment',
      'let the coach use this source',
      'modes',
      'modes & coach',
      'live assistance',
      'context documents',
      'live coach',
      'connections',
      'métis coach',
      'coach',
      'company intel',
      'meeting prep 360 (monid.ai)',
      'monid',
      'monid 360',
      'meeting prep 360',
      'linkedin',
      'live tips',
      'right edge',
      'talk share',
      'cadence',
      'gentle',
      'standard',
      'strict'
    ]
  },
  {
    id: 'ai',
    label: 'AI Models',
    group: 'advanced',
    icon: Cpu,
    keywords: [
      'failover order',
      'priority',
      'paste any api key',
      'base model · fast, cheap',
      'thinking model · hard, coding questions',
      'pick your workspace',
      'thinking agent · hard, coding questions · optional',
      'prefer a free backup when a paid provider runs out',
      'switch before hitting a limit',
      'speaker identification (beta)',
      'save voiceprints',
      'ai',
      'ai models',
      'provider',
      'api key',
      'api keys',
      'anthropic',
      'openai',
      'dust',
      'dust cli · your agents',
      'claude code',
      'codex',
      'thinking mode',
      'model',
      'your account',
      'cli integration', // search alias: the card title is now "AI from your CLI"
      'ai from your cli',
      'fallback',
      'indexing fallback',
      'offline indexing',
      'backups & limits',
      'nvidia',
      'nim',
      'oauth',
      'connect',
      'speaker identification',
      'your coding level',
      'api',
      'custom instructions',
      'prompt'
    ]
  },
  {
    id: 'audio',
    label: 'Speech & dictation',
    group: 'advanced',
    icon: Mic,
    keywords: [
      'accessibility',
      'smart dictation',
      'dictation indicator',
      'live transcription & speak to text',
      'on-device speech model',
      'optional components',
      'also on this device',
      'speech on this computer',
      'on-device speech backup',
      'cloud speech',
      'prefer large live whisper (development)',
      'use speak to text (dictation)',
      'speak to text shortcut',
      'press once to start, again to stop',
      'keep the microphone ready for a few seconds',
      'play a sound when dictation starts and stops',
      'remember what i dictate on this computer',
      'when a field will not take typing',
      'try it here',
      'live preview in pill',
      'menu bar activity icon',
      'correction whisper',
      'paste recovery hint',
      'pause media while dictating',
      'audio quality alerts',
      'smart spacing and casing',
      'smart auto-lists',
      'fast streaming pre-decode',
      'continuous hands-free (hotmic)',
      'fact-guarded ai polish',
      'transform highlighted text',
      'recover interrupted clips',
      'voice insights',
      'spell known names correctly',
      ...AUDIO_ENGINE_KEYWORDS
    ]
  },
  {
    id: 'connections',
    label: 'Connections',
    group: 'advanced',
    icon: Link2,
    keywords: [
      'api key',
      'expose read-only metis context to local ai tools',
      'allow local phone capture over wi-fi',
      'add an https server',
      'advanced: manual token or enterprise endpoint',
      'mcp endpoint url',
      'enable local mcp server',
      'enable phone companion',
      'advanced: custom mcp url or json-rpc',
      'connections',
      'operator-managed connections',
      'power & integrations',
      'local ai tools',
      'local ai tools (mcp server)',
      'phone companion',
      'phone companion (wi-fi qr)',
      'qr',
      'pipedream',
      'slack',
      'notion',
      'linear',
      'jira',
      'salesforce',
      'asana',
      'airtable',
      'trello',
      'google docs',
      'google sheets',
      'push',
      'polo pre-sales',
      'odoo',
      'hubspot',
      'spotlight ref',
      'custom mcp',
      'custom mcp servers',
      'crm',
      'integrations',
      'connectors',
      'mcp'
    ]
  },
  {
    id: 'intelligence',
    label: 'Intelligence',
    group: 'advanced',
    icon: Network,
    keywords: [
      'meeting-note assumption',
      'intelligence dashboard',
      'claude.md',
      'publish meeting intelligence',
      'build a knowledge graph of my notes',
      'auto-rebuild after each note',
      'mantu intelligence',
      'intelligence',
      'brain',
      'meetings & follow-up',
      'published wiki',
      'published wiki (dust-readable)',
      'knowledge graph',
      'time saved',
      'estimate',
      'consolidation',
      'token',
      'batch index',
      'brain consolidation',
      'batch index (1–2× / day)',
      'extra batch extracts between slots',
      '06:00',
      '12:00',
      '18:00',
      'local time',
      'intelligence index',
      'reorganize'
    ]
  },
  {
    id: 'shortcuts',
    label: 'Shortcuts',
    group: 'advanced',
    icon: Keyboard,
    keywords: [
      'shortcuts',
      'keyboard shortcuts',
      'hotkeys',
      'keybinds',
      'quick commands',
      'command palette',
      'commands'
    ]
  },
  {
    id: 'about',
    label: 'About',
    group: 'advanced',
    icon: Info,
    keywords: [
      'quality',
      'report a problem or suggest a feature',
      'latency',
      'by provider',
      'why métis',
      'why “métis”',
      'thanks',
      'version',
      'credits',
      'updates',
      'usage',
      'ratings',
      'feedback',
      'report a problem',
      'suggest a feature',
      'support',
      'administrator settings',
      'show administrator settings'
    ]
  }
]

/** Legacy tab ids and the active section that now owns their content. */
const MOVED_TABS: Record<string, ActiveTabId> = {
  calendar: 'meetings',
  coach: 'modes'
}

/** Settings opens here when no pane was saved: what Métis records comes first. */
export const DEFAULT_SETTINGS_TAB: ActiveTabId = 'meetings'

/** Every id a saved pane may hold: the active tabs plus the moved ones (see resolveSettingsTab). */
export const SAVED_PANE_IDS: readonly string[] = [...TABS.map((t) => t.id), ...Object.keys(MOVED_TABS)]

/** Resolves a tab id (a caller's target or a saved pane) to an active tab; null when it names none. */
export function resolveSettingsTab(id: string | null | undefined): ActiveTabId | null {
  const target = id == null ? id : (MOVED_TABS[id] ?? id)
  return TABS.find((t) => t.id === target)?.id ?? null
}

/** Case/diacritic-insensitive substring test so "metis" matches "Métis" in search. */
function fuzzyIncludes(haystack: string, needle: string): boolean {
  const norm = (s: string): string =>
    s
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
  return norm(haystack).includes(norm(needle))
}

/**
 * Pure search over TABS, extracted out of the component so it is unit-testable without a render
 * harness. Matches a tab's label plus its keywords (see the INVARIANT comment above TABS).
 */
export function searchSettingsTabs(query: string): (SettingsTab & { matchedKeyword?: string })[] {
  const q = query.trim()
  if (!q) return []
  return TABS.filter((t) => fuzzyIncludes(t.label, q) || t.keywords.some((k) => fuzzyIncludes(k, q))).map((t) => ({
    ...t,
    matchedKeyword: t.keywords.find((k) => fuzzyIncludes(k, q))
  }))
}

/**
 * The sections the sidebar lists. Basics always; Advanced when the group is open. With the group closed, the open
 * section and any search match from Advanced stay listed, so a selected or found section never disappears.
 */
export function visibleSettingsTabs({
  advancedOpen,
  activeTab,
  matchIds
}: {
  advancedOpen: boolean
  activeTab: string
  matchIds: readonly string[]
}): SettingsTab[] {
  return TABS.filter((t) => t.group === 'basics' || advancedOpen || t.id === activeTab || matchIds.includes(t.id))
}
