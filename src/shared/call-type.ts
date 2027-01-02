/**
 * CallType (enterprise plan D9): every meeting gets exactly one, and it is the routing gate for the brain's
 * retention filter. Pure and deterministic. The classifier runs BEFORE extraction in a fixed order:
 *   1. an explicit user / admin label (still the brain route the user set)
 *   2. a specific stored mode (sales, cold-call, interview). General, Meeting and custom do not
 *   3. an internal-only attendee list, including when the title names a customer or a candidate
 *   4. the calendar title: that mode's route, or delivery/internal when the product mode is Meeting
 *   5. the extraction model's own call_type + confidence (resolved by `resolveCallType`)
 * Below `CALL_TYPE_MIN_CONFIDENCE` a model verdict counts as unknown.
 */
import { z } from 'zod'
import { CALL_TYPE_SUBTYPES } from './call-type-catalog'
import { classifyMeetingMode } from './meeting-mode'

export { CALL_TYPE_SUBTYPES }

export const CallCategorySchema = z.enum(['sales', 'recruiting', 'delivery', 'internal', 'personal', 'unknown'])
export type CallCategory = z.infer<typeof CallCategorySchema>
export const CallTypeSourceSchema = z.enum(['user', 'mode', 'calendar', 'model'])
export type CallTypeSource = z.infer<typeof CallTypeSourceSchema>

/** Why a meeting was not extracted into the brain (content-free reason codes). */
export const RetentionSkipReasonSchema = z.enum([
  'confidential',
  'employment_excluded',
  'personal',
  'unclassified',
  'brain_disabled',
  'retention_expired'
])
export type RetentionSkipReason = z.infer<typeof RetentionSkipReasonSchema>

export const CALL_TYPE_MIN_CONFIDENCE = 0.7

export const CallTypeSchema = z.object({
  category: CallCategorySchema,
  subtype: z.string().optional(),
  source: CallTypeSourceSchema.default('model'),
  confidence: z.number().min(0).max(1).default(0)
})
export type CallType = z.infer<typeof CallTypeSchema>

/** Which context store a call routes to. */
export type CallRoute = 'sales' | 'recruiting' | 'delivery' | 'internal' | 'none'

export function routeFor(ct: Pick<CallType, 'category'>): CallRoute {
  switch (ct.category) {
    case 'sales':
    case 'recruiting':
    case 'delivery':
    case 'internal':
      return ct.category
    default:
      return 'none'
  }
}

/** A label such as `sales/negotiation` or `internal`; null when it is not a known category / subtype. */
export function parseCallTypeLabel(
  raw: string | undefined | null
): { category: CallCategory; subtype?: string } | null {
  if (!raw) return null
  const [cat, sub] = raw
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_')
    .split('/')
  const parsed = CallCategorySchema.safeParse(cat)
  if (!parsed.success) return null
  if (!sub) return { category: parsed.data }
  const allowed: readonly string[] = CALL_TYPE_SUBTYPES[parsed.data]
  return allowed.includes(sub) ? { category: parsed.data, subtype: sub } : { category: parsed.data }
}

/** Brain route for a kept mode. Meeting and General do not decide a route by themselves. */
const CALL_TYPE_FOR_MODE: Record<string, { category: CallCategory; subtype?: string }> = {
  sales: { category: 'sales' },
  'cold-call': { category: 'sales', subtype: 'discovery' },
  interview: { category: 'recruiting' }
}

/** Own keys only. `__proto__`, `constructor` and `toString` are not modes (MQA-325). */
function brainRouteForMode(mode: string): { category: CallCategory; subtype?: string } | undefined {
  if (!Object.prototype.hasOwnProperty.call(CALL_TYPE_FOR_MODE, mode)) return undefined
  return CALL_TYPE_FOR_MODE[mode]
}

/** Domain part of one address, lower case; null for anything that is not an address. Never returns the local part. */
export function emailDomain(address: string): string | null {
  const m = address
    .trim()
    .toLowerCase()
    .match(/^[^\s@<>]+@([a-z0-9.-]+\.[a-z]{2,})>?$/)
  return m ? m[1] : null
}

/** Distinct attendee domains from a free list (comma / semicolon / space separated, optional `Name <a@b>`). */
export function attendeeDomains(raw: string | undefined): string[] {
  if (!raw) return []
  const out = new Set<string>()
  for (const token of raw.split(/[,;\s]+/)) {
    const d = emailDomain(token.replace(/^.*</, '').replace(/>.*$/, ''))
    if (d) out.add(d)
  }
  return [...out]
}

export interface CallTypeInput {
  /** `call_type:` frontmatter label written by the user or an admin. */
  label?: string
  /** `mode:` frontmatter (the app mode the meeting was recorded in). */
  mode?: string
  title?: string
  /** Raw attendee list; only the domains are read. */
  attendees?: string
  /** The organisation's own e-mail domains, needed to recognise an internal-only meeting. */
  ownDomains?: readonly string[]
}

function foldCalendarTitle(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}

/** Meeting-product titles that still had a brain category on the base classifier. */
const DELIVERY_TITLE = /\b(?:kick-?off|steering|copil|comite de pilotage|retro(?:spective)?|retrospectiva)\b/
const INTERNAL_TITLE = new RegExp(
  '\\b(?:1(?:[:/-]|[- ]?on[- ]?)1|one[- ]on[- ]one|team sync|stand-?up|weekly sync|' +
    'sprint planning|all[- ]hands|training|formation|treinamento)\\b'
)

function calendarBrainFromTitle(title: string | null | undefined): { category: 'delivery' | 'internal' } | null {
  const folded = foldCalendarTitle(title ?? '')
  if (!folded) return null
  if (DELIVERY_TITLE.test(folded)) return { category: 'delivery' }
  if (INTERNAL_TITLE.test(folded)) return { category: 'internal' }
  return null
}

/** The product classification is the mode (`classifyMeetingMode`). This returns only the brain route. */
export function classifyCallDeterministic(input: CallTypeInput): CallType | null {
  const label = parseCallTypeLabel(input.label)
  if (label) return { ...label, source: 'user', confidence: 1 }

  const decision = classifyMeetingMode(input)
  if (decision.source === 'stored') {
    const mapped = brainRouteForMode(decision.mode)
    if (mapped) return { ...mapped, source: 'mode', confidence: 0.9 }
  }

  const own = new Set((input.ownDomains ?? []).map((d) => d.toLowerCase()))
  const domains = attendeeDomains(input.attendees)
  const internalOnly = own.size > 0 && domains.length > 0 && domains.every((d) => own.has(d))
  const fromTitle = calendarBrainFromTitle(input.title)
  // An internal-only invite stays internal even when the title names a customer or a candidate.
  // A title that is already internal keeps the title rule's confidence.
  if (internalOnly && fromTitle?.category !== 'internal') {
    return { category: 'internal', source: 'calendar', confidence: 0.75 }
  }

  const generic = decision.mode === 'general' || decision.mode === 'meeting'
  if (decision.source === 'stored' && !generic) {
    return internalOnly ? { category: 'internal', source: 'calendar', confidence: 0.75 } : null
  }
  if (decision.source === 'calendar') {
    const mapped = brainRouteForMode(decision.mode)
    if (mapped) return { ...mapped, source: 'calendar', confidence: 0.8 }
  }
  if (fromTitle) return { ...fromTitle, source: 'calendar', confidence: 0.8 }
  return null
}

/** Step 4: combine the deterministic verdict with the model's. Anything below the threshold is unknown. */
export function resolveCallType(deterministic: CallType | null, model: CallType | undefined): CallType {
  if (deterministic) return deterministic
  if (model && model.confidence >= CALL_TYPE_MIN_CONFIDENCE && model.category !== 'unknown') {
    return { ...model, source: 'model' }
  }
  return { category: 'unknown', source: 'model', confidence: model?.confidence ?? 0 }
}

/** True when the user still has to classify. Personal is a choice already made: nothing is stored, nothing is asked. */
export const needsClassification = (ct: Pick<CallType, 'category'>): boolean => ct.category === 'unknown'
