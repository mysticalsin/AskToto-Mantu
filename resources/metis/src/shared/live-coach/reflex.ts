import type { TranscriptLine } from '../transcript-line'
import { speechLines } from './pace'

export type ReflexKind = 'pricing' | 'competitor' | 'security' | 'timeline' | 'question'

export interface LiveReflex {
  kind: ReflexKind
  label: string
  matchedText: string
  detectedAtMs: number
}

export const REFLEX_LABELS: Readonly<Record<ReflexKind, string>> = {
  pricing: 'Pricing pushback detected, framing counter',
  competitor: 'Competitor mentioned, checking angle',
  security: 'Compliance question heard, pulling proof',
  timeline: 'Timeline concern heard, shaping next step',
  question: 'Direct question heard, drafting answer'
}

const MAX_MATCHED_TEXT_CHARS = 160

/** Priority order: pricing -> competitor -> security -> timeline -> question. */
const REFLEX_RULES: readonly { kind: ReflexKind; pattern: RegExp }[] = [
  {
    kind: 'pricing',
    pattern:
      /\b(?:price|pricing|budget|costs?|expensive|discount|roi|quotes?|fees?|tarifs?|prix|cher|remise|devis|couts?)\b/i
  },
  {
    kind: 'competitor',
    pattern:
      /\b(?:competitors?|alternatives?|already using|comparing|other vendor|another vendor|incumbent|concurrents?|deja utilise|autre fournisseur)\b/i
  },
  {
    kind: 'security',
    pattern:
      /\b(?:security|gdpr|rgpd|soc\s?2|iso\s?27001|compliance|legal|privacy|infosec|conformite|securite|juridique|donnees)\b/i
  },
  {
    kind: 'timeline',
    pattern:
      /\b(?:timelines?|deadlines?|delay(?:ed|s)?|block(?:ed|ing|er|s)?|migration|rollout|go-live|implementation|delais?|calendrier|retard|bloquant|deploiement)\b/i
  },
  {
    kind: 'question',
    pattern:
      /\?|^(?:how|what|why|when|who|where|which|can you|do you|could you|would you|is there|are you|will you|what about|combien|comment|pourquoi|quand|est-ce|pouvez-vous|avez-vous)\b/i
  }
]

function normalizeForMatch(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function classifyTurn(text: string): ReflexKind | null {
  const normalized = normalizeForMatch(text)
  if (normalized.length === 0) return null
  for (const rule of REFLEX_RULES) {
    if (rule.pattern.test(normalized)) return rule.kind
  }
  return null
}

/**
 * Pure sub-millisecond reflex detector for live buyer turns.
 * Inspects newly arrived final `them` lines newest first, returning the highest-priority reflex match.
 */
export function detectLiveReflex(
  lines: readonly TranscriptLine[],
  sinceIndex: number,
  nowMs: number
): LiveReflex | null {
  const recent = speechLines(lines).slice(Math.max(0, sinceIndex))
  for (let idx = recent.length - 1; idx >= 0; idx--) {
    const line = recent[idx]
    if (line.speaker !== 'them') continue
    const kind = classifyTurn(line.text)
    if (!kind) continue
    return {
      kind,
      label: REFLEX_LABELS[kind],
      matchedText: line.text.replace(/\s+/g, ' ').trim().slice(0, MAX_MATCHED_TEXT_CHARS),
      detectedAtMs: nowMs
    }
  }
  return null
}
