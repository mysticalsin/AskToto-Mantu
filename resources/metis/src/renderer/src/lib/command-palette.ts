/**
 * command-palette.ts: pure state machine, command filtering, and inline company-prep parser
 * for Metis's universal command palette (Cmd+K / Ctrl+K).
 */

export type CommandGroup = 'Prepare' | 'Meetings' | 'Presence' | 'Coach' | 'Recent' | 'Settings'

export const COMMAND_GROUPS: readonly CommandGroup[] = [
  'Prepare',
  'Meetings',
  'Presence',
  'Coach',
  'Recent',
  'Settings'
]

export interface CommandItem {
  id: string
  label: string
  group: CommandGroup
  keywords?: readonly string[]
  shortcut?: string
  icon?: string
  run: () => void
}

export type CommandPaletteState =
  | { phase: 'closed' }
  | { phase: 'open'; mode: 'commands'; query: string; activeIndex: number }
  | { phase: 'open'; mode: 'prep'; company: string }
  | { phase: 'open'; mode: 'coach-demo' }

export type CommandPaletteEvent =
  | { type: 'open' }
  | { type: 'close' }
  | { type: 'toggle' }
  | { type: 'set-query'; query: string }
  | { type: 'move'; delta: 1 | -1; count: number }
  | { type: 'enter-prep'; company?: string }
  | { type: 'enter-coach-demo' }
  | { type: 'back-to-commands' }

export const INITIAL_COMMAND_PALETTE_STATE: CommandPaletteState = { phase: 'closed' }

const openCommands = (): CommandPaletteState => ({
  phase: 'open',
  mode: 'commands',
  query: '',
  activeIndex: 0
})

export function reduceCommandPalette(
  state: CommandPaletteState,
  event: CommandPaletteEvent
): CommandPaletteState {
  switch (event.type) {
    case 'open':
      return openCommands()
    case 'close':
      return state.phase === 'closed' ? state : { phase: 'closed' }
    case 'toggle':
      return state.phase === 'closed' ? openCommands() : { phase: 'closed' }
    case 'set-query':
      if (state.phase !== 'open' || state.mode !== 'commands') return state
      if (state.query === event.query && state.activeIndex === 0) return state
      return { phase: 'open', mode: 'commands', query: event.query, activeIndex: 0 }
    case 'move': {
      if (state.phase !== 'open' || state.mode !== 'commands') return state
      if (event.count <= 0) {
        return state.activeIndex === 0 ? state : { ...state, activeIndex: 0 }
      }
      const next = (((state.activeIndex + event.delta) % event.count) + event.count) % event.count
      return next === state.activeIndex ? state : { ...state, activeIndex: next }
    }
    case 'enter-prep':
      return { phase: 'open', mode: 'prep', company: (event.company ?? '').trim() }
    case 'enter-coach-demo':
      return { phase: 'open', mode: 'coach-demo' }
    case 'back-to-commands':
      return state.phase === 'closed' ? state : openCommands()
  }
}

const PREP_COMMAND_RE = /^(?:prep|brief)\s+(.+)$/i

/** Parses `prep <company>` or `brief <company>` into the trimmed company name, or null. */
export function parsePrepCommand(query: string): string | null {
  const trimmed = query.trim()
  if (!trimmed) return null
  const match = PREP_COMMAND_RE.exec(trimmed)
  if (!match) return null
  const company = (match[1] ?? '').trim()
  return company.length > 0 ? company : null
}

/** True when a free-text query looks like a standalone company name suitable for instant Prep lookup. */
export function looksLikeCompanyQuery(query: string): boolean {
  const trimmed = query.trim()
  if (trimmed.length < 2 || trimmed.length > 80) return false
  if (/@|https?:\/\/|[\r\n\t]/.test(trimmed)) return false
  if (!/[a-zA-Z0-9]/.test(trimmed)) return false
  return trimmed.split(/\s+/).length <= 5
}

function isWordBoundary(text: string, index: number): boolean {
  if (index === 0) return true
  const prev = text.charAt(index - 1)
  return prev === ' ' || prev === '-' || prev === '_' || prev === '/' || prev === ':'
}

function subsequenceScore(text: string, query: string): number {
  let qi = 0
  let first = -1
  let last = -1
  for (let ti = 0; ti < text.length && qi < query.length; ti += 1) {
    if (text.charAt(ti) === query.charAt(qi)) {
      if (first === -1) first = ti
      last = ti
      qi += 1
    }
  }
  if (qi !== query.length) return 0
  const span = Math.max(1, last - first + 1)
  const tightness = Math.min(9, Math.round((query.length / span) * 9))
  return 20 + tightness
}

function scoreField(rawText: string, query: string): number {
  const text = rawText.toLowerCase()
  if (!text) return 0
  if (text === query) return 120
  if (text.startsWith(query)) return 100
  const idx = text.indexOf(query)
  if (idx !== -1) {
    if (isWordBoundary(text, idx)) return 80
    // Check if any later occurrence lands on a word boundary
    let nextIdx = text.indexOf(query, idx + 1)
    while (nextIdx !== -1) {
      if (isWordBoundary(text, nextIdx)) return 80
      nextIdx = text.indexOf(query, nextIdx + 1)
    }
    return 60
  }
  return subsequenceScore(text, query)
}

function scoreCommand(item: CommandItem, query: string): number {
  let best = scoreField(item.label, query)
  if (item.keywords) {
    for (const kw of item.keywords) {
      const s = scoreField(kw, query)
      if (s > 0) best = Math.max(best, Math.max(1, s - 5))
    }
  }
  const groupScore = scoreField(item.group, query)
  if (groupScore > 0) best = Math.max(best, Math.max(1, groupScore - 10))
  if (best > 0) return best

  // Multi-token fallback across label + keywords + group
  const tokens = query.split(/\s+/).filter(Boolean)
  if (tokens.length > 1) {
    const haystack = [item.label, item.group, ...(item.keywords ?? [])].join(' ').toLowerCase()
    if (tokens.every((t) => haystack.includes(t))) return 45
  }
  return 0
}

/** Deterministic fuzzy/substring filter: exact prefix > word boundary > substring > ordered subsequence. */
export function filterCommands(items: readonly CommandItem[], query: string): CommandItem[] {
  const q = query.trim().toLowerCase()
  if (!q) return [...items]
  const scored: Array<{ item: CommandItem; score: number; index: number }> = []
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]!
    const score = scoreCommand(item, q)
    if (score > 0) scored.push({ item, score, index })
  }
  scored.sort((a, b) => b.score - a.score || a.index - b.index)
  return scored.map((entry) => entry.item)
}
