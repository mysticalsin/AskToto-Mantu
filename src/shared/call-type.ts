/**
 * CallType (enterprise plan D9): every meeting gets exactly one, and it is the routing gate for the brain's
 * retention filter. Pure and deterministic. The classifier runs BEFORE extraction in a fixed order:
 *   1. an explicit user / admin label
 *   2. the app mode the meeting was recorded in (source_mode)
 *   3. the calendar title and the attendee e-mail DOMAINS (an address is never kept)
 *   4. the extraction model's own call_type + confidence (resolved by `resolveCallType`)
 * Below `CALL_TYPE_MIN_CONFIDENCE` a model verdict counts as unknown.
 */
import { z } from 'zod'

export const CALL_TYPE_SUBTYPES = {
  sales: ['discovery', 'demo', 'proposal', 'negotiation', 'account_review', 'renewal', 'partner'],
  recruiting: ['screening', 'technical_interview', 'final_interview', 'offer', 'reference_check'],
  delivery: ['kickoff', 'status', 'steering', 'support', 'retrospective'],
  internal: ['team_sync', 'one_to_one', 'planning', 'training'],
  personal: [],
  unknown: []
} as const satisfies Record<string, readonly string[]>

export const CallCategorySchema = z.enum(['sales', 'recruiting', 'delivery', 'internal', 'personal', 'unknown'])
export type CallCategory = z.infer<typeof CallCategorySchema>
export const CallTypeSourceSchema = z.enum(['user', 'mode', 'calendar', 'model'])
export type CallTypeSource = z.infer<typeof CallTypeSourceSchema>

/** Why a meeting was not extracted into the brain (content-free reason codes). */
export const RetentionSkipReasonSchema = z.enum(['confidential', 'employment_excluded', 'personal', 'unclassified'])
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

const MODE_MAP: Record<string, { category: CallCategory; subtype?: string }> = {
  sales: { category: 'sales' },
  negotiation: { category: 'sales', subtype: 'negotiation' },
  presentation: { category: 'sales', subtype: 'demo' },
  'cold-call': { category: 'sales', subtype: 'discovery' },
  support: { category: 'delivery', subtype: 'support' },
  interview: { category: 'recruiting' },
  recruiting: { category: 'recruiting' }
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

const TITLE_RULES: Array<{ re: RegExp; type: { category: CallCategory; subtype?: string } }> = [
  {
    re: /\b(?:interview|entretien|entrevista|candidat\w*|screening|recrutement|recrutamento|hiring)\b/,
    type: { category: 'recruiting', subtype: 'screening' }
  },
  {
    re: /\b(?:kick-?off|steering|copil|comite de pilotage|retro(?:spective)?|retrospectiva)\b/,
    type: { category: 'delivery' }
  },
  {
    re: /\b(?:qbr|business review|account review|revue de compte)\b/,
    type: { category: 'sales', subtype: 'account_review' }
  },
  { re: /\b(?:renewal|renouvellement|renovacao)\b/, type: { category: 'sales', subtype: 'renewal' } },
  {
    re: /\b(?:demo|demonstration|demonstracao|discovery|decouverte|descoberta|proposal|proposition commerciale|proposta)\b/,
    type: { category: 'sales' }
  },
  {
    re: /\b(?:1[:/ -]?1|one[- ]on[- ]one|team sync|stand-?up|weekly sync|sprint planning|all[- ]hands|training|formation|treinamento)\b/,
    type: { category: 'internal' }
  }
]

function fold(s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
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

/** Steps 1-3 of the order. Returns null when none of them decides (the model gets the last word then). */
export function classifyCallDeterministic(input: CallTypeInput): CallType | null {
  const label = parseCallTypeLabel(input.label)
  if (label) return { ...label, source: 'user', confidence: 1 }

  const mode = input.mode ? MODE_MAP[input.mode.trim().toLowerCase()] : undefined
  if (mode) return { ...mode, source: 'mode', confidence: 0.9 }

  const own = new Set((input.ownDomains ?? []).map((d) => d.toLowerCase()))
  const domains = attendeeDomains(input.attendees)
  const title = fold(input.title ?? '')
  const rule = title ? TITLE_RULES.find((r) => r.re.test(title)) : undefined
  const internalOnly = own.size > 0 && domains.length > 0 && domains.every((d) => own.has(d))
  if (rule) {
    // A customer-facing keyword on an internal-only invite is not a customer call.
    if (internalOnly && rule.type.category !== 'internal')
      return { category: 'internal', source: 'calendar', confidence: 0.75 }
    return { ...rule.type, source: 'calendar', confidence: 0.8 }
  }
  if (internalOnly) return { category: 'internal', source: 'calendar', confidence: 0.75 }
  // External domains alone say "customer, partner or candidate" but not which: the model decides.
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

/** True when the user still has to classify (nothing is stored until they do). */
export const needsClassification = (ct: Pick<CallType, 'category'>): boolean =>
  ct.category === 'unknown' || ct.category === 'personal'
