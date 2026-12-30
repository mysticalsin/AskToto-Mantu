/**
 * One classification for a meeting: a kept built-in mode or a custom id.
 * Recruiting, Negotiation, Presentation and Support are not modes. Their ids fold
 * into the closest kept mode. Calendar titles and call-type labels choose that
 * same mode. They do not produce a second product label.
 */
import { canonicalCallTypeLabel } from './call-type-catalog'

export const FOLDED_MODE_TO = {
  recruiting: 'interview',
  negotiation: 'sales',
  presentation: 'meeting',
  support: 'general'
} as const

export type FoldedModeId = keyof typeof FOLDED_MODE_TO

const KEPT_FROM_TITLE = ['general', 'meeting', 'sales', 'cold-call', 'interview'] as const
type TitleMode = (typeof KEPT_FROM_TITLE)[number]

export function isFoldedModeId(id: string): id is FoldedModeId {
  return Object.prototype.hasOwnProperty.call(FOLDED_MODE_TO, id)
}

/** Exact retired id only. Does not trim, so callers that reject whitespace stay strict. */
export function foldedModeId(id: string): string {
  return isFoldedModeId(id) ? FOLDED_MODE_TO[id] : id
}

/** Trim, then fold a retired built-in. Custom ids and anything else stay. Blank stays blank. */
export function canonicalizeModeId(id: string): string {
  return foldedModeId(id.trim())
}

/** Settings `mode`. Blank becomes General. Retired built-ins fold. Custom ids stay. */
export function settingsMode(value: string): string {
  const id = canonicalizeModeId(value)
  return id.length >= 1 && id.length <= 60 ? id : 'general'
}

/** Zod input for a built-in id. Retired ids fold; anything else is left for the enum to reject. */
export function coerceBuiltinMode(value: unknown): unknown {
  if (typeof value !== 'string') return value
  const trimmed = value.trim()
  if (!trimmed) return value
  return foldedModeId(trimmed)
}

export function foldModePrompts(prompts: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  const folded: Array<[string, string]> = []
  for (const [key, value] of Object.entries(prompts)) {
    const extra = typeof value === 'string' ? value.trim() : ''
    if (isFoldedModeId(key)) {
      if (extra) folded.push([FOLDED_MODE_TO[key], extra])
    } else out[key] = value
  }
  for (const [to, extra] of folded) {
    const kept = out[to]
    if (typeof kept !== 'string' || !kept.trim()) out[to] = extra
    else if (!kept.includes(extra)) out[to] = `${kept.trim()}\n\n${extra}`
  }
  return out
}

/** A custom mode whose id is a retired built-in is not custom. The kept mode already owns it. */
export function foldCustomModes<T extends { id: string }>(modes: readonly T[]): T[] {
  return modes.filter((mode) => !isFoldedModeId(mode.id))
}

const DOC_CAP = 25

/** Move docs off retired mode ids. The kept list stays first. Cap is the settings limit. */
export function foldContextDocs<T>(docs: Record<string, readonly T[]>): Record<string, T[]> {
  const out: Record<string, T[]> = {}
  const folded: Array<[string, readonly T[]]> = []
  for (const [key, value] of Object.entries(docs)) {
    if (isFoldedModeId(key)) folded.push([FOLDED_MODE_TO[key], value])
    else out[key] = [...value]
  }
  for (const [to, incoming] of folded) {
    const merged = out[to] ?? []
    const seen = new Set(merged.map((item) => JSON.stringify(item)))
    for (const item of incoming) {
      if (merged.length >= DOC_CAP) break
      const mark = JSON.stringify(item)
      if (seen.has(mark)) continue
      seen.add(mark)
      merged.push(item)
    }
    if (merged.length) out[to] = merged
  }
  return out
}

function foldTitle(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}

const TITLE_MODE_RULES: ReadonlyArray<{ re: RegExp; mode: TitleMode }> = [
  {
    re: /\b(?:interview|entretien|entrevista|candidat\w*|screening|recrutement|recrutamento|hiring)\b/,
    mode: 'interview'
  },
  // A delivery word beats a later sales or cold-call word. Interview stays above this rule.
  {
    re: /\b(?:kick-?off|steering|copil|comite de pilotage|retro(?:spective)?|retrospectiva)\b/,
    mode: 'meeting'
  },
  { re: /\b(?:cold[- ]?calls?|prospecting|prospection)\b/, mode: 'cold-call' },
  {
    re: /\b(?:qbr|business review|account review|revue de compte|renewal|renouvellement|renovacao)\b/,
    mode: 'sales'
  },
  {
    re: /\b(?:demo|demonstration|demonstracao|discovery|decouverte|descoberta|proposal)\b/,
    mode: 'sales'
  },
  { re: /\b(?:proposition commerciale|proposta|negotiation)\b/, mode: 'sales' },
  {
    re: /\b(?:presentation|1(?:[:/-]|[- ]?on[- ]?)1|one[- ]on[- ]one|team sync|stand-?up|weekly sync)\b/,
    mode: 'meeting'
  },
  { re: /\b(?:sprint planning|all[- ]hands|training|formation|treinamento)\b/, mode: 'meeting' },
  { re: /\b(?:support|ticket|incident|helpdesk)\b/, mode: 'general' }
]

/** Calendar title → one kept mode. Null when the title does not decide. */
export function modeFromCalendarTitle(title: string | null | undefined): TitleMode | null {
  const folded = foldTitle(title ?? '')
  if (!folded) return null
  return TITLE_MODE_RULES.find((rule) => rule.re.test(folded))?.mode ?? null
}

/** A stored call-type label → the kept mode it now is. Null when it is not a known label. */
export function modeFromCallTypeLabel(raw: string | null | undefined): string | null {
  const canonical = canonicalCallTypeLabel(raw)
  if (!canonical) return null
  const [category, subtype] = canonical.split('/')
  if (category === 'sales' && subtype === 'discovery') return 'cold-call'
  if (category === 'sales') return 'sales'
  if (category === 'recruiting') return 'interview'
  if (category === 'delivery' && subtype === 'support') return 'general'
  if (category === 'delivery' || category === 'internal') return 'meeting'
  if (category === 'personal') return 'general'
  return null
}

export type MeetingModeSource = 'label' | 'stored' | 'calendar' | 'none'

const STORED_MODE_ID = /^[A-Za-z0-9_.-]{1,64}$/

/**
 * The meeting's one classification.
 * An explicit call-type label wins. A specific stored mode (sales, cold-call, interview, custom)
 * wins over the title. General and Meeting do not: a title that names sales, cold-call, interview,
 * or (for General) Meeting replaces them. Then the calendar title, then General.
 */
export function classifyMeetingMode(input: { mode?: string | null; title?: string | null; label?: string | null }): {
  mode: string
  source: MeetingModeSource
} {
  const fromLabel = modeFromCallTypeLabel(input.label)
  if (fromLabel) return { mode: fromLabel, source: 'label' }
  const raw = typeof input.mode === 'string' ? input.mode.trim() : ''
  const stored = raw && STORED_MODE_ID.test(raw) ? foldedModeId(raw) : ''
  const fromTitle = modeFromCalendarTitle(input.title)
  if (stored && fromTitle && titleReplacesGeneric(stored, fromTitle)) {
    return { mode: fromTitle, source: 'calendar' }
  }
  if (stored) return { mode: stored, source: 'stored' }
  if (fromTitle) return { mode: fromTitle, source: 'calendar' }
  return { mode: 'general', source: 'none' }
}

/** General yields to any decided title. Meeting yields only to sales, cold-call, or interview. */
function titleReplacesGeneric(stored: string, titleMode: TitleMode): boolean {
  if (stored === 'general') return titleMode !== 'general'
  if (stored === 'meeting') return titleMode === 'sales' || titleMode === 'cold-call' || titleMode === 'interview'
  return false
}
