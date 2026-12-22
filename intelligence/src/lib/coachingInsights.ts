import type { Category, CoachingInsight, Grounding } from '../types/data'
import { slug } from './slug.ts'
import type { BrainDeal, Conf } from './brainAdapter.ts'

/** Coaching insights clustered from each deal's feedback and missed signals. */

export const groundingOf = (c: Conf): Grounding => (c === 'EXTRACTED' ? 'verified' : c === 'INFERRED' ? 'assumed' : 'unknown')

/** Display-taxonomy bucketing only (keyword heuristic), a UI grouping aid, not an extracted fact. */
export function categorize(text: string): Category {
  const t = text.toLowerCase()
  if (/(price|pricing|cost|budget|expensive|rate|discount)/.test(t)) return 'pricing'
  if (/(competitor|competing|rival|other (bid|offer|vendor))/.test(t)) return 'competitor'
  if (/(deadline|timeline|date|schedule|delay|q[1-4]|quarter)/.test(t)) return 'timing'
  if (/(integration|technical|architecture|api|platform|migration|security)/.test(t)) return 'technical-fit'
  if (/(relationship|trust|team|stakeholder|sponsor|champion)/.test(t)) return 'relationship'
  if (/(contract|terms|commercial|payment|sow|scope)/.test(t)) return 'commercial-model'
  return 'process'
}

/**
 * Confidence engine for coaching insights. Three honest inputs, no flat defaults (the first version
 * hardcoded 0.6 everywhere and the whole Coaching view read as an identical wall of "60%"):
 *   1. Source tag from the extraction (EXTRACTED = the model could quote the moment, INFERRED = a
 *      judgement, AMBIGUOUS = a stretch) → base 0.85 / 0.55 / 0.35.
 *   2. Corroboration: the same pattern observed again (another meeting or deal) raises confidence
 *      +0.06 per extra observation, capped at +0.18, repetition is evidence.
 *   3. Anchor quote: any verbatim transcript anchor adds +0.05 and flips grounding to 'verified'.
 * Cap 0.95. Grounding: quoted → verified; INFERRED → assumed; AMBIGUOUS → unknown.
 */
function insightConfidence(base: Conf, observations: number, hasQuote: boolean): { confidence: number; grounding: Grounding } {
  const baseScore = base === 'EXTRACTED' ? 0.85 : base === 'INFERRED' ? 0.55 : 0.35
  const corroboration = Math.min(0.18, Math.max(0, observations - 1) * 0.06)
  const quoteBoost = hasQuote ? 0.05 : 0
  return {
    confidence: Math.min(0.95, baseScore + corroboration + quoteBoost),
    grounding: hasQuote ? 'verified' : groundingOf(base)
  }
}

/** Grouping key: same category + the first significant words, repeated coaching themes cluster into
 *  ONE insight with a real n_observations instead of n copies each claiming a single observation. */
function patternKey(category: Category, text: string): string {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, '')
    .split(/\s+/)
    .filter((w) => w.length > 3 && !['this', 'that', 'with', 'from', 'their', 'client', 'next', 'call'].includes(w))
    .slice(0, 4)
  return `${category}|${words.join('-')}`
}

interface RawObservation {
  kind: 'feedback' | 'missed'
  text: string
  why: string
  quote: string
  confidence: Conf
  meeting: string
  dealSlug: string
}

export function toInsights(deals: BrainDeal[]): CoachingInsight[] {
  const observations: RawObservation[] = []
  for (const d of deals) {
    const dealId = d.id || slug(d.name)
    for (const f of d.feedback ?? []) {
      observations.push({ kind: 'feedback', text: f.note, why: '', quote: f.quote ?? '', confidence: f.confidence ?? 'INFERRED', meeting: f.meeting, dealSlug: dealId })
    }
    for (const ms of d.missed_signals ?? []) {
      observations.push({ kind: 'missed', text: ms.statement, why: ms.why_it_matters, quote: ms.quote ?? '', confidence: ms.confidence ?? 'INFERRED', meeting: ms.meeting, dealSlug: dealId })
    }
  }

  // Cluster repeated patterns across meetings/deals, corroboration is what earns confidence.
  const groups = new Map<string, RawObservation[]>()
  for (const o of observations) {
    const key = patternKey(categorize(o.text), o.text)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(o)
  }

  const out: CoachingInsight[] = []
  let i = 0
  for (const group of groups.values()) {
    // Best-evidenced observation leads the card; the rest corroborate.
    const rank = (c: Conf): number => (c === 'EXTRACTED' ? 2 : c === 'INFERRED' ? 1 : 0)
    const lead = [...group].sort((a, b) => rank(b.confidence) - rank(a.confidence) || b.quote.length - a.quote.length)[0]
    const dealsIn = [...new Set(group.map((o) => o.dealSlug))]
    const meetingsIn = new Set(group.map((o) => o.meeting))
    // "Quoted evidence" is a claim about the whole group, so every item needs its own quote.
    const hasQuote = group.every((o) => o.quote.length > 0)
    const { confidence, grounding } = insightConfidence(lead.confidence, meetingsIn.size, hasQuote)
    out.push({
      insight_id: `insight-${i++}-${lead.dealSlug}`,
      pattern: lead.text,
      n_observations: group.length,
      deals: dealsIn,
      what_happened: lead.kind === 'missed' ? lead.text : `Observed during ${lead.meeting}`,
      why_it_matters:
        lead.why ||
        (meetingsIn.size > 1
          ? `Recurred across ${meetingsIn.size} meetings: a pattern, not a one-off.`
          : lead.kind === 'missed'
            ? 'An opening the seller did not pursue.'
            : 'Coaching note grounded in this call.'),
      // Both branches prefix lead.text rather than echo it bare, so the card never prints the same
      // sentence twice under "pattern" and "coaching move" (it used to for every non-missed insight).
      coaching_move:
        lead.kind === 'missed'
          ? `Next call, pursue this directly: ${lead.text}`
          : `Bring this up directly next call and get their real read: ${lead.text}`,
      category: categorize(lead.text),
      confidence,
      grounding,
      sources: group
        .slice(0, 5)
        .map((o) => ({ file: o.meeting, quote_or_paraphrase: o.quote || o.text, quoted: !!o.quote }))
    })
  }
  return out
}
