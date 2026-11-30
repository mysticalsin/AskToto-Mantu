import type { ComponentType } from 'react'
import { Cpu, Info, Mic, ShieldCheck, Wand2, type LucideIcon } from 'lucide-react'
import { AUDIO_TAB_KEYWORDS } from './audio-tab-keywords'

export type ActiveTabId = 'personalize' | 'ai' | 'audio' | 'privacy' | 'about'

/** Includes moved tab ids so legacy deep links and saved panes still typecheck and route via resolveSettingsTab. */
export type TabId = ActiveTabId | 'meetings' | 'intelligence' | 'coach' | 'profile'

export interface SettingsTab {
  id: ActiveTabId
  label: string
  icon: LucideIcon | ComponentType<{ size?: number }>
  keywords: string[]
}

// `keywords` seed the search field: each list covers the real card titles living under that tab
// (see the `<Section title=...>` calls), so a search never promises a match that is not there.
//
// INVARIANT: fuzzyIncludes(keyword, query) matches when a KEYWORD contains the typed query as a
// substring, so a Section's exact title is only findable if some keyword in its tab's list contains
// it verbatim. Whenever a `<Section title="...">` is added or renamed under a tab, add that exact
// title text to this tab's `keywords` too.
export const TABS: SettingsTab[] = [
  {
    id: 'personalize',
    label: 'General',
    icon: Wand2,
    keywords: [
      'general',
      'modes & display',
      'appearance',
      'show métis on',
      'display',
      'monitor',
      'screen',
      'transparency',
      'opacity',
      'glass',
      'modes',
      'language',
      'custom instructions',
      'prompt',
      'identity',
      'member pass',
      'member number',
      'serial',
      'install date',
      'about you',
      'account',
      'microsoft account',
      'license',
      'keyboard shortcuts',
      'hotkeys',
      'tap control',
      'sign out',
      'quit'
    ]
  },
  {
    id: 'ai',
    label: 'AI & Connections',
    icon: Cpu,
    keywords: [
      'provider',
      'api key',
      'anthropic',
      'openai',
      'dust',
      'claude code',
      'codex',
      'thinking mode',
      'model',
      'your account',
      'model provider',
      'cli integration', // search alias: the card title is now "AI from your CLI"
      'ai from your cli',
      'fallback',
      'indexing fallback',
      'offline indexing',
      'backups & limits',
      'nvidia',
      'nim',
      'cloudflare',
      'cloudflare · ai gateway',
      'worker',
      'ai gateway',
      'workers ai',
      'metis_proxy_key',
      'oauth',
      'connect',
      'cloudflare account id',
      'cf ai gateway id',
      'speaker identification',
      'api',
      'mantu intelligence',
      'intelligence',
      'brain',
      'meetings & follow-up',
      'published wiki',
      'polo pre-sales',
      'connections',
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
      'odoo',
      'hubspot',
      'spotlight ref',
      'custom mcp',
      'crm',
      'integrations',
      'knowledge graph',
      'task management',
      'book next steps',
      'action items',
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
      'intelligence index'
    ]
  },
  {
    id: 'audio',
    label: 'Speech & Meetings',
    icon: Mic,
    keywords: [
      ...AUDIO_TAB_KEYWORDS,
      'speech',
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
      'retention',
      'danger zone',
      'export or erase',
      'export',
      'erase',
      'delete',
      'ingest',
      'métis coach',
      'coach',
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
    id: 'privacy',
    label: 'Privacy',
    icon: ShieldCheck,
    keywords: [
      'screen capture',
      'screen access',
      'conversation memory',
      'follow-up',
      'memory',
      'recording consent',
      'sensitive data',
      'redact',
      'your data',
      'permissions',
      'usage',
      'organisation reporting',
      'Organisation reporting',
      'operator',
      'Operator',
      'operator url',
      'skill improvement',
      'ingest secret'
    ]
  },
  {
    id: 'about',
    label: 'About',
    icon: Info,
    keywords: ['why métis', 'thanks', 'version', 'credits', 'updates', 'ratings']
  }
]

/** Tab ids that moved into the 5-tab Settings IA and the active tab that now owns their content. */
const MOVED_TABS: Record<string, ActiveTabId> = {
  calendar: 'audio',
  meetings: 'audio',
  coach: 'audio',
  intelligence: 'ai',
  profile: 'personalize'
}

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
