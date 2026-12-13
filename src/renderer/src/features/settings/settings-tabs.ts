import type { ComponentType } from 'react'
import {
  Calendar,
  Cpu,
  Info,
  Keyboard,
  Link2,
  Mic,
  Network,
  Settings2,
  ShieldCheck,
  User,
  Wand2,
  type LucideIcon
} from 'lucide-react'
import { AUDIO_TAB_KEYWORDS } from './audio-tab-keywords'

export type ActiveTabId =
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
    icon: Settings2,
    keywords: [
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
      'language',
      'live answers',
      'saved summary',
      'custom instructions',
      'prompt'
    ]
  },
  {
    id: 'profile',
    label: 'Account',
    icon: User,
    keywords: [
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
      'quit'
    ]
  },
  {
    id: 'modes',
    label: 'Modes & Coach',
    icon: Wand2,
    keywords: [
      'modes',
      'modes & coach',
      'context documents',
      'live coach',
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
    icon: Cpu,
    keywords: [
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
      'your coding level',
      'api'
    ]
  },
  {
    id: 'connections',
    label: 'Connections',
    icon: Link2,
    keywords: [
      'connections',
      'operator-managed connections',
      'power & integrations',
      'local ai tools',
      'webhooks',
      'phone companion',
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
    icon: Network,
    keywords: [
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
    id: 'audio',
    label: 'Speech & Audio',
    icon: Mic,
    keywords: [...AUDIO_TAB_KEYWORDS]
  },
  {
    id: 'meetings',
    label: 'Meetings',
    icon: Calendar,
    keywords: [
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
      'ingest'
    ]
  },
  {
    id: 'shortcuts',
    label: 'Shortcuts',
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
    id: 'privacy',
    label: 'Privacy',
    icon: ShieldCheck,
    keywords: [
      'screen capture',
      'screen access',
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
      'ingest secret'
    ]
  },
  {
    id: 'about',
    label: 'About',
    icon: Info,
    keywords: ['why métis', 'why “métis”', 'thanks', 'version', 'credits', 'updates', 'ratings', 'feedback', 'support']
  }
]

/** Legacy tab ids and the active section that now owns their content. */
const MOVED_TABS: Record<string, ActiveTabId> = {
  calendar: 'meetings',
  coach: 'modes'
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
