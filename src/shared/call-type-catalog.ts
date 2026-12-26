/**
 * The CallType vocabulary and the words the UI uses for it (enterprise plan D9). Pure and dependency-free so the
 * overlay renderer, the main process and the Mantu Intelligence bundle all read one list. The routing rules live
 * in call-type.ts; this file owns only names, so a new subtype is added in exactly one place.
 */
export const CALL_TYPE_SUBTYPES = {
  sales: ['discovery', 'demo', 'proposal', 'negotiation', 'account_review', 'renewal', 'partner'],
  recruiting: ['screening', 'technical_interview', 'final_interview', 'offer', 'reference_check'],
  delivery: ['kickoff', 'status', 'steering', 'support', 'retrospective'],
  internal: ['team_sync', 'one_to_one', 'planning', 'training'],
  personal: [],
  unknown: []
} as const satisfies Record<string, readonly string[]>

export type CatalogCategory = keyof typeof CALL_TYPE_SUBTYPES
export type CatalogSource = 'user' | 'mode' | 'calendar' | 'model'

/** What the app shows for one meeting's call type. Never holds content. */
export interface CallTypeView {
  category: CatalogCategory
  subtype?: string
  source: CatalogSource
  /** True when nothing is stored for the meeting until the user classifies it. */
  needsClassification?: boolean
}

export interface CallTypeListItem extends CallTypeView {
  /** Present only for meetings that still need a call type, so they can be labelled from a list. */
  title?: string
  date?: string
}
/** Meeting basename to its call type. A meeting the brain has not seen yet is absent. */
export type CallTypeListResult = Record<string, CallTypeListItem>

export const CALL_CATEGORY_LABEL: Record<CatalogCategory, string> = {
  sales: 'Sales',
  recruiting: 'Recruiting',
  delivery: 'Delivery',
  internal: 'Internal',
  personal: 'Personal',
  unknown: 'Unclassified'
}

const SUBTYPE_LABEL: Record<string, string> = {
  discovery: 'Discovery',
  demo: 'Demo',
  proposal: 'Proposal',
  negotiation: 'Negotiation',
  account_review: 'Account review',
  renewal: 'Renewal',
  partner: 'Partner',
  screening: 'Screening',
  technical_interview: 'Technical interview',
  final_interview: 'Final interview',
  offer: 'Offer',
  reference_check: 'Reference check',
  kickoff: 'Kickoff',
  status: 'Status',
  steering: 'Steering',
  support: 'Support',
  retrospective: 'Retrospective',
  team_sync: 'Team sync',
  one_to_one: 'One to one',
  planning: 'Planning',
  training: 'Training'
}

export const CALL_SOURCE_LABEL: Record<CatalogSource, string> = {
  user: 'set by you',
  mode: 'from the mode',
  calendar: 'from the title or invite',
  model: 'model guess'
}

export const subtypeLabel = (subtype: string): string =>
  Object.prototype.hasOwnProperty.call(SUBTYPE_LABEL, subtype)
    ? SUBTYPE_LABEL[subtype]
    : subtype.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())

/** "Sales · Negotiation" */
export function callTypeName(ct: Pick<CallTypeView, 'category' | 'subtype'>): string {
  const base = CALL_CATEGORY_LABEL[ct.category]
  return ct.subtype ? `${base} · ${subtypeLabel(ct.subtype)}` : base
}

/** "Sales · Negotiation (from the title or invite)". An unclassified meeting reads "Needs a call type". */
export function callTypeText(ct: CallTypeView): string {
  if (ct.needsClassification || ct.category === 'unknown') return 'Needs a call type'
  return `${callTypeName(ct)} (${CALL_SOURCE_LABEL[ct.source]})`
}

export interface CallTypeChoice {
  /** The label the set channel accepts: `sales` or `sales/negotiation`. */
  value: string
  label: string
  group: string
}

/** The menu: every category on its own, then each of its subtypes. `unknown` is never a choice. */
export function callTypeChoices(): CallTypeChoice[] {
  const out: CallTypeChoice[] = []
  for (const category of Object.keys(CALL_TYPE_SUBTYPES) as CatalogCategory[]) {
    if (category === 'unknown') continue
    const group = CALL_CATEGORY_LABEL[category]
    out.push({
      value: category,
      label: category === 'personal' ? 'Personal (nothing is stored)' : `${group} (any)`,
      group
    })
    for (const sub of CALL_TYPE_SUBTYPES[category] as readonly string[])
      out.push({ value: `${category}/${sub}`, label: subtypeLabel(sub), group })
  }
  return out
}

/** `sales/negotiation` for a known pair, `sales` for a bare category; null for anything else (no silent downgrade). */
export function canonicalCallTypeLabel(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const [cat, sub, extra] = raw.trim().toLowerCase().split('/')
  if (extra !== undefined || !cat || cat === 'unknown') return null
  if (!Object.prototype.hasOwnProperty.call(CALL_TYPE_SUBTYPES, cat)) return null
  if (sub === undefined || sub === '') return cat
  return (CALL_TYPE_SUBTYPES[cat as CatalogCategory] as readonly string[]).includes(sub) ? `${cat}/${sub}` : null
}
