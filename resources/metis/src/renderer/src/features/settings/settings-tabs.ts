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

// Icons are Lucide components except Mantu Intelligence, which carries the official Mantu "M" mark —
// both render through the same `<t.icon size={14} />` call, so the type is the shared size-taking shape.
export interface SettingsTab {
  id: TabId
  label: string
  icon: LucideIcon | ComponentType<{ size?: number }>
  keywords: string[]
}

// `keywords` seed the search field — each list is the REAL card titles living under that tab (see the
// `<Section title=...>` calls), so a search never promises a match that isn't actually there.
//
// INVARIANT: fuzzyIncludes(keyword, query) matches when a KEYWORD contains the typed query as a
// substring — so a Section's exact title is only findable if some keyword in its tab's list is at
// least that long and contains it verbatim. Whenever a `<Section title="...">` is added or renamed
// under a tab, add that exact title text to this tab's `keywords` too (case/diacritic-insensitive —
// no need to match punctuation exactly, but don't rely on a shorter substring standing in for it).
export const TABS: SettingsTab[] = [
  // Id stays 'personalize'; the label names both Modes (taught in onboarding) and the appearance controls.
  {
    id: 'personalize',
    label: 'Modes & Display',
    icon: Wand2,
    keywords: [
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
      'context documents',
      'where métis sits',
      'right edge',
      'keep métis above other windows',
      'above other windows',
      'taskbar',
      'always on top',
      'always keep answers open'
    ]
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
      'cli integration', // search alias: the card title is now "AI from your CLI"
      'ai from your cli',
      'backups & limits',
      'failover order',
      'nvidia',
      'nim',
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
      'save voiceprints',
      'api'
    ]
  },
  {
    // Wave 5 Settings IA: user-facing label "Speech" (plan: AI · Speech · Brain · Integrations · Privacy).
    // Tab id stays 'audio' so persisted deep-links / managed-config and every `tab === 'audio'` guard keep working.
    id: 'audio',
    label: 'Speech',
    icon: Mic,
    keywords: AUDIO_TAB_KEYWORDS
  },
  {
    // Calendar lives here too: its sign-in, meeting alerts and agenda are the first cards on this tab.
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
      'launch at login',
      'encrypt transcripts at rest',
      'meeting alerts',
      'auto record meetings',
      'tell the teams meeting chat',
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
    // Wave 5: label "Brain" — CRM/MCP push lives here as Integrations content under the same tab
    // (overlay width cannot afford a tenth tab). Keywords keep old "Intelligence" / CRM search hits.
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
      'connections',
      'dust',
      'crm',
      'integrations',
      'knowledge graph',
      'servers you add',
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
      'suggestions',
      'extra batch extracts between slots',
      '06:00',
      '12:00',
      '18:00',
      'local time',
      'intelligence index'
    ]
  },
  {
    id: 'coach',
    label: 'Coach',
    icon: Radio,
    keywords: [
      'live coach',
      'coach',
      'before a meeting',
      'external meetings',
      'internal meetings',
      'company intel',
      'how often',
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
      'screen reader',
      'private view',
      'keep my chats on this computer',
      'require consent reminder',
      'i will inform participants before recording',
      'background observation',
      'screen access',
      'conversation memory',
      'follow-up',
      'memory',
      'recording consent',
      'sensitive data',
      'redact',
      'permissions',
      'diagnostics',
      'usage',
      'organisation reporting',
      'Organisation reporting',
      'operator',
      'Operator',
      'operator url',
      'ingest secret'
    ]
  },
  // Identity + About you + Keybinds: the member pass is the hero; who you are and how you
  // drive Métis stay on the same tab so we do not add a tenth pill. Tab id stays `profile`.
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
      'account',
      'microsoft account',
      'dust',
      'sign in to dust',
      "today's agenda",
      'license',
      'keyboard shortcuts',
      'hotkeys',
      'sign out',
      'quit'
    ]
  },
  {
    id: 'about',
    label: 'About',
    icon: Info,
    keywords: ['why métis', 'thanks', 'version', 'credits', 'updates', 'ratings']
  }
]

/** Tab ids that no longer exist and the tab that took their content over. */
const MOVED_TABS: Record<string, TabId> = { calendar: 'meetings' }

/** Every id a saved pane may hold: the current tabs plus the moved ones (see resolveSettingsTab). */
export const SAVED_PANE_IDS: readonly string[] = [...TABS.map((t) => t.id), ...Object.keys(MOVED_TABS)]

/** Resolves a tab id (a caller's target or a saved pane) to a tab that exists; null when it names none. */
export function resolveSettingsTab(id: string | null | undefined): TabId | null {
  const target = id == null ? id : (MOVED_TABS[id] ?? id)
  return TABS.find((t) => t.id === target)?.id ?? null
}

/** Case/diacritic-insensitive substring test — lets "metis" match "Métis" in search. */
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
 * harness (Settings.tsx has none — see Settings.contract.test.ts header note). Matches a tab's
 * label plus its keywords (see the INVARIANT comment above TABS): every real Section title in a
 * tab must appear in that tab's keywords, so a search for it here is a real proof, not a hope.
 */
export function searchSettingsTabs(query: string): (SettingsTab & { matchedKeyword?: string })[] {
  const q = query.trim()
  if (!q) return []
  return TABS.filter((t) => fuzzyIncludes(t.label, q) || t.keywords.some((k) => fuzzyIncludes(k, q))).map((t) => ({
    ...t,
    matchedKeyword: t.keywords.find((k) => fuzzyIncludes(k, q))
  }))
}
