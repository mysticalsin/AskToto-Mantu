/**
 * Post-extraction retention validator (enterprise plan S2). The authoritative, deterministic guard: whatever the
 * model returned, nothing reaches the brain unless it passes here.
 *
 *  - special categories (GDPR Art. 9 / 10) and personal-life content: the item is dropped; when only one free-text
 *    sentence of a multi-sentence note is the problem and the evidence quote is clean, that sentence is cut instead
 *  - recruiting calls (D4a) additionally drop protected characteristics and proxies
 *  - evidence (D7): an item without a verbatim quote that occurs in the prepared transcript is dropped
 *  - contact PII that slipped through is stripped from every stored string
 *  - the opportunity block of a sales / delivery call (S3b) goes through the same item filter, and its coaching items
 *    must quote the user's own line (D5); it is removed on every other route
 *  - internal calls keep only the commitments owned by the user, with no people, stance or quotes about colleagues
 * It reports counts only, never content (D8).
 */
import type { MeetingExtraction } from './brain'
import { alignQuote } from './grounding'
import { stripContactPii, emptyPiiCounts, type ContactPiiCounts } from './brain-contact-pii'
import { detectSensitive, type FilterCategory } from './brain-retention-lexicon'
import type { BrainRetentionPolicy } from './brain-retention-policy'
import type { CallRoute } from './call-type'
import { parseTurns } from './brain-call-metrics'
import { filterOpportunityBlock } from './brain-opportunity-filter'

export interface RetentionReport {
  route: CallRoute
  /** Items dropped (or sentences cut) per category. */
  categories: Partial<Record<FilterCategory, number>>
  evidenceMissing: number
  evidenceUnverifiable: number
  /** Items outside the internal-call scope (not owned by the user, or profiling). */
  outOfScope: number
  clausesCut: number
  pii: ContactPiiCounts
  itemsKept: number
  itemsDropped: number
}

const LANGUAGE_MARKER = /^_?\[conversation switches to [^\]]+\]_?$/gm
const EVIDENCE_THRESHOLD = 0.9
const MIN_CLAUSE_CHARS = 15

type Extraction = MeetingExtraction

interface Ctx {
  report: RetentionReport
  recruiting: boolean
  requireEvidence: boolean
  grounding: string
}

const bump = (r: RetentionReport, cats: FilterCategory[]): void => {
  for (const c of cats) r.categories[c] = (r.categories[c] ?? 0) + 1
}

function scan(ctx: Ctx, strings: ReadonlyArray<string | null | undefined>): FilterCategory[] {
  const found = new Set<FilterCategory>()
  for (const s of strings) if (s) for (const c of detectSensitive(s, { recruiting: ctx.recruiting })) found.add(c)
  return [...found]
}

/** Remove only the flagged sentences; null when nothing substantial would remain. */
function cutClauses(ctx: Ctx, text: string): string | null {
  const parts = text.split(/(?<=[.!?;])\s+|\n+/).filter(Boolean)
  if (parts.length < 2) return null
  const kept = parts.filter((p) => scan(ctx, [p]).length === 0)
  if (kept.length === parts.length) return text
  const joined = kept.join(' ').trim()
  return joined.length >= MIN_CLAUSE_CHARS ? joined : null
}

function evidenceVerdict(ctx: Ctx, quote: string): 'ok' | 'missing' | 'unverifiable' {
  if (!ctx.requireEvidence) return 'ok'
  if (!quote.trim()) return 'missing'
  return alignQuote(quote, ctx.grounding, EVIDENCE_THRESHOLD) ? 'ok' : 'unverifiable'
}

interface ItemSpec<T> {
  /** Free-text fields that may be cut sentence-wise instead of dropping the item. */
  clauseFields: Array<keyof T & string>
  /** Other text fields: any hit drops the item. */
  strictFields: Array<keyof T & string>
  quoteField: keyof T & string
}

function filterItems<T extends Record<string, unknown>>(ctx: Ctx, items: T[], spec: ItemSpec<T>): T[] {
  const out: T[] = []
  for (const item of items) {
    const str = (k: string): string => (typeof item[k] === 'string' ? (item[k] as string) : '')
    const strictHits = scan(ctx, [...spec.strictFields.map(str), str(spec.quoteField)])
    if (strictHits.length) {
      bump(ctx.report, strictHits)
      ctx.report.itemsDropped++
      continue
    }
    const next: Record<string, unknown> = { ...item }
    let dropped = false
    for (const f of spec.clauseFields) {
      const hits = scan(ctx, [str(f)])
      if (!hits.length) continue
      bump(ctx.report, hits)
      const cut = cutClauses(ctx, str(f))
      if (cut === null) {
        dropped = true
        break
      }
      next[f] = cut
      ctx.report.clausesCut++
    }
    if (dropped) {
      ctx.report.itemsDropped++
      continue
    }
    const verdict = evidenceVerdict(ctx, str(spec.quoteField))
    if (verdict !== 'ok') {
      if (verdict === 'missing') ctx.report.evidenceMissing++
      else ctx.report.evidenceUnverifiable++
      ctx.report.itemsDropped++
      continue
    }
    ctx.report.itemsKept++
    out.push(next as T)
  }
  return out
}

const SKIP_KEYS = new Set(['source_file', 'sourceDigest', 'sourceRootId', 'date', 'call_type'])

function cleanStrings<T>(value: T, pii: ContactPiiCounts): T {
  if (typeof value === 'string') {
    const r = stripContactPii(value)
    for (const k of Object.keys(pii) as Array<keyof ContactPiiCounts>) pii[k] += r.counts[k]
    return r.text as unknown as T
  }
  if (Array.isArray(value)) return value.map((v) => cleanStrings(v, pii)) as unknown as T
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) out[k] = SKIP_KEYS.has(k) ? v : cleanStrings(v, pii)
    return out as T
  }
  return value
}

/** The recruiting slice: evidence and questions pass the same sensitivity, evidence and quote rules as every item. */
function filterRecruiting(ctx: Ctx, r: Extraction['recruiting']): Extraction['recruiting'] {
  if (!r) return undefined
  return {
    ...r,
    evidence: filterItems(ctx, r.evidence, {
      clauseFields: ['statement'],
      strictFields: ['competency'],
      quoteField: 'quote'
    }),
    questions: filterItems(ctx, r.questions, {
      clauseFields: ['question'],
      strictFields: ['topic'],
      quoteField: 'quote'
    })
  }
}

/** True when the commitment's owner is the signed-in user (the extraction labels them 'you'). */
export const ownedByUser = (by: string): boolean => /^(?:you|me|moi|eu|voce)$/i.test(by.trim())

export function applyRetentionFilter(
  x: Extraction,
  preparedText: string,
  route: CallRoute,
  policy: BrainRetentionPolicy,
  owned: (by: string) => boolean = ownedByUser
): { extraction: Extraction; report: RetentionReport } {
  const report: RetentionReport = {
    route,
    categories: {},
    evidenceMissing: 0,
    evidenceUnverifiable: 0,
    outOfScope: 0,
    clausesCut: 0,
    pii: emptyPiiCounts(),
    itemsKept: 0,
    itemsDropped: 0
  }
  const ctx: Ctx = {
    report,
    recruiting: route === 'recruiting',
    requireEvidence: policy.requireEvidence,
    grounding: preparedText.replace(LANGUAGE_MARKER, '')
  }
  const internal = route === 'internal'
  const scoped = <T>(items: T[], inScope: (t: T) => boolean): T[] => {
    const kept = items.filter(inScope)
    report.outOfScope += items.length - kept.length
    report.itemsDropped += items.length - kept.length
    return kept
  }

  const signals = internal ? scoped(x.signals, () => false) : x.signals
  const missed = internal ? scoped(x.missed_signals, () => false) : x.missed_signals
  const feedback = internal ? scoped(x.feedback, () => false) : x.feedback
  const facts = internal ? scoped(x.numeric_facts, () => false) : x.numeric_facts
  const commitments = internal ? scoped(x.commitments, (c) => owned(c.by)) : x.commitments

  const topicHits = x.topics.map((t) => scan(ctx, [t]))
  topicHits.forEach((h) => bump(report, h))
  const dealHits = x.deal ? scan(ctx, [x.deal.name, x.deal.stage]) : []
  bump(report, dealHits)

  const sellRoute = route === 'sales' || route === 'delivery'
  const userText = parseTurns(ctx.grounding)
    .filter((t) => t.side === 'you')
    .map((t) => t.text)
    .join('\n')
  const opportunity =
    x.opportunity && sellRoute
      ? filterOpportunityBlock(x.opportunity, {
          items: (items, spec) => filterItems(ctx, items, spec),
          grounded: (q) => !!alignQuote(q, ctx.grounding, EVIDENCE_THRESHOLD),
          groundedInUser: (q) => userText !== '' && !!alignQuote(q, userText, EVIDENCE_THRESHOLD),
          hasUserLines: userText !== '',
          outOfScope: (n) => {
            report.outOfScope += n
            report.itemsDropped += n
          }
        })
      : undefined

  const result: Extraction = {
    ...x,
    opportunity,
    call_metrics: sellRoute ? x.call_metrics : undefined,
    title24: scan(ctx, [x.title24]).length ? '' : x.title24,
    topics: x.topics.filter((_, i) => topicHits[i].length === 0),
    signals: filterItems(ctx, signals, { clauseFields: ['statement'], strictFields: [], quoteField: 'quote' }),
    missed_signals: filterItems(ctx, missed, {
      clauseFields: ['statement', 'why_it_matters'],
      strictFields: [],
      quoteField: 'quote'
    }),
    commitments: filterItems(ctx, commitments, {
      clauseFields: [],
      strictFields: ['text', 'due_hint'],
      quoteField: 'quote'
    }),
    numeric_facts: filterItems(ctx, facts, { clauseFields: [], strictFields: [], quoteField: 'quote' }),
    feedback: filterItems(ctx, feedback, { clauseFields: ['note'], strictFields: [], quoteField: 'quote' }),
    people: internal ? [] : x.people.map((p) => (p.role && scan(ctx, [p.role]).length ? { ...p, role: null } : p)),
    recruiting: ctx.recruiting ? filterRecruiting(ctx, x.recruiting) : undefined,
    account: ctx.recruiting || internal ? null : x.account,
    deal: ctx.recruiting || internal || dealHits.length ? null : x.deal
  }
  if (internal) report.outOfScope += x.people.length
  if (result.deal) {
    const d = result.deal
    const evidenceHit = scan(ctx, [d.band_evidence, d.velocity.evidence]).length > 0
    result.deal = {
      ...d,
      band_evidence: evidenceHit ? '' : d.band_evidence,
      velocity: evidenceHit ? { ...d.velocity, evidence: '' } : d.velocity,
      amount: d.amount && scan(ctx, [d.amount.quote]).length ? undefined : d.amount,
      close_date: d.close_date && scan(ctx, [d.close_date.quote]).length ? undefined : d.close_date
    }
  }
  return { extraction: cleanStrings(result, report.pii), report }
}

/** Content-free audit detail for `brain.retention_filtered` (D8): counts and codes only. */
export function retentionAuditDetail(
  report: RetentionReport,
  callType: { category: string; source: string }
): Record<string, unknown> {
  return {
    outcome: 'filtered',
    route: report.route,
    call_category: callType.category,
    call_source: callType.source,
    categories: { ...report.categories },
    evidence_missing: report.evidenceMissing,
    evidence_unverifiable: report.evidenceUnverifiable,
    out_of_scope: report.outOfScope,
    clauses_cut: report.clausesCut,
    pii: { ...report.pii },
    items_kept: report.itemsKept,
    items_dropped: report.itemsDropped
  }
}
