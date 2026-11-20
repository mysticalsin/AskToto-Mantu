import type { ComponentType } from 'react'
import { Cpu, FolderOpen, IdCard, Info, Mic, Radio, ShieldCheck, Wand2, type LucideIcon } from 'lucide-react'
import { MantuMark } from '../../components/MantuMark'
import { AUDIO_TAB_KEYWORDS } from './audio-tab-keywords'

export type TabId =
  | 'ai'
  | 'personalize'
  | 'audio'
  | 'privacy'
  | 'meetings'
  | 'intelligence'
  | 'coach'
  | 'about'
  | 'profile'

// Icons are Lucide components except Mantu Intelligence, which carries the official Mantu "M" mark.
// Both render through the same `<t.icon size={14} />` call, so the type is the shared size-taking shape.
export interface SettingsTab {
  id: TabId
  label: string
  icon: LucideIcon | ComponentType<{ size?: number }>
  keywords: string[]
}

// `keywords` seed the search field. Each list is the real card titles under that tab, so a search
// never promises a match that is not actually there.
//
// INVARIANT: fuzzyIncludes(keyword, query) matches when a keyword contains the typed query as a
// substring, so a Section's exact title is only findable if some keyword in its tab's list is at
// least that long and contains it verbatim. Whenever a `<Section title="...">` is added or renamed
// under a tab, add that exact title text to this tab's `keywords` too (case and diacritic insensitive).
export const TABS: SettingsTab[] = [
  // Tab id stays 'personalize' (nothing keys off the label). The label covers both children:
  // the transparency slider and the Modes editor.
  {
    id: 'personalize',
    label: 'Modes & Display',
    icon: Wand2,
    keywords: ['appearance', 'transparency', 'opacity', 'glass', 'modes', 'language', 'custom instructions', 'prompt']
  },
  {
    id: 'ai',
    label: 'AI',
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
      'other providers',
      'model provider',
      'cli integration',
      'fallback',
      'indexing fallback',
      'offline indexing',
      'backups & limits',
      'nvidia',
      'nim',
      'race a backup provider',
      'hedge',
      'cloudflare',
      'worker',
      'ai gateway',
      'workers ai',
      'metis_proxy_key',
      'oauth',
      'connect',
      'cloudflare account id',
      'cf ai gateway id',
      'speaker identification',
      'api'
    ]
  },
  {
    // Wave 5 Settings IA: user-facing label "Speech" (plan: AI, Speech, Brain, Integrations, Privacy).
    // Tab id stays 'audio' so persisted deep-links and every `tab === 'audio'` guard keep working.
    id: 'audio',
    label: 'Speech',
    icon: Mic,
    keywords: AUDIO_TAB_KEYWORDS
  },
  {
    // Calendar lives here too: sign-in, meeting alerts and the agenda are cards on this section.
    id: 'meetings',
    label: 'Meetings',
    icon: FolderOpen,
    keywords: [
      'notifications',
      'microsoft',
      'outlook',
      'microsoft / outlook',
      "today's agenda",
      'calendar',
      'sign in',
      'meetings & transcripts',
      'folder',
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
    // Wave 5: label "Brain". CRM and MCP push live here as Integrations content under the same tab.
    // Keywords keep old "Intelligence" and CRM search hits.
    id: 'intelligence',
    label: 'Brain',
    icon: MantuMark,
    keywords: [
      'mantu intelligence',
      'intelligence',
      'brain',
      'meetings & follow-up',
      'published wiki',
      'polo pre-sales',
      'crm',
      'integrations',
      'knowledge graph',
      'plane',
      'clickup',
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
      'America/Toronto',
      'intelligence index'
    ]
  },
  {
    id: 'coach',
    label: 'Coach',
    icon: Radio,
    keywords: ['coach']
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
  // Identity, About you and Keybinds stay on one section. Tab id stays `profile`.
  {
    id: 'profile',
    label: 'Identity',
    icon: IdCard,
    keywords: [
      'identity',
      'member pass',
      'member number',
      'serial',
      'install date',
      'about you',
      'license',
      'keyboard shortcuts',
      'hotkeys',
      'tap control'
    ]
  },
  {
    id: 'about',
    label: 'About',
    icon: Info,
    keywords: ['why métis', 'thanks', 'version', 'credits', 'updates']
  }
]

/** Tab ids that no longer exist, and the section that took their content. */
const MOVED_TABS: Record<string, TabId> = { calendar: 'meetings' }

/** Every id a saved pane may hold: the current sections plus the moved ones. */
export const SAVED_PANE_IDS: readonly string[] = [...TABS.map((t) => t.id), ...Object.keys(MOVED_TABS)]

/** Resolves a tab id to a section that exists. Null when it names none. */
export function resolveSettingsTab(id: string | null | undefined): TabId | null {
  const target = id == null ? id : (MOVED_TABS[id] ?? id)
  return TABS.find((t) => t.id === target)?.id ?? null
}

/** Case and diacritic insensitive substring test, so "metis" matches "Métis". */
function fuzzyIncludes(haystack: string, needle: string): boolean {
  const norm = (s: string): string =>
    s
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
  return norm(haystack).includes(norm(needle))
}

/**
 * Pure search over TABS. Matches a section label plus its keywords (see the invariant above TABS).
 */
export function searchSettingsTabs(query: string): (SettingsTab & { matchedKeyword?: string })[] {
  const q = query.trim()
  if (!q) return []
  return TABS.filter((t) => fuzzyIncludes(t.label, q) || t.keywords.some((k) => fuzzyIncludes(k, q))).map((t) => ({
    ...t,
    matchedKeyword: t.keywords.find((k) => fuzzyIncludes(k, q))
  }))
}
