/**
 * Decision labels and the local-day helper, kept free of imports: the Intelligence bundle uses them and must not
 * pull a schema library in through brain-decision.ts. brain-decision.ts re-exports both, so main and renderer
 * imports stay as they were.
 */

/** The one label per objection category, used by the Record decision form and the customer decisions view. The keys
 *  are checked against OBJECTION_CATEGORIES in brain-decision.ts. */
export const DECISION_CATEGORY_LABELS: Record<
  'price' | 'timing' | 'technical' | 'competitor' | 'authority' | 'trust' | 'process' | 'other',
  string
> = {
  price: 'Price',
  timing: 'Timing',
  technical: 'Technical fit',
  competitor: 'Competitor',
  authority: 'Decision maker',
  trust: 'Trust',
  process: 'Process',
  other: 'Other'
}

/** Local calendar day as YYYY-MM-DD (toISOString would give the UTC day, wrong late in the evening). */
export function localDay(d: Date = new Date()): string {
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}
