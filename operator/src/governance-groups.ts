import type { GroupRow, OperatorStore } from './store'

export interface GovernanceGroupSpec {
  id: string
  name: string
  tier: string
  notes: string
  pillar: 'Commercial' | 'Talent' | 'Executive' | 'Operations'
}

/**
 * Canonical Mantu Group governance taxonomy for Métis seat governance, policy scoping, and reporting.
 * Order matches the governance hierarchy requested for Operator Groups.
 */
export const GOVERNANCE_GROUPS: readonly GovernanceGroupSpec[] = [
  {
    id: 'gov-sales',
    name: 'Sales',
    tier: 'metis',
    notes: 'Account executives, business development, and commercial pipeline teams.',
    pillar: 'Commercial'
  },
  {
    id: 'gov-recruitment',
    name: 'Recruitment',
    tier: 'metis',
    notes: 'Talent acquisition, sourcing, and candidate interview operations.',
    pillar: 'Talent'
  },
  {
    id: 'gov-top-management',
    name: 'Top Management',
    tier: 'metis',
    notes: 'Executive committee, managing directors, and strategic leadership.',
    pillar: 'Executive'
  },
  {
    id: 'gov-it',
    name: 'IT',
    tier: 'metis',
    notes: 'IT operations, security, workplace engineering, and internal systems.',
    pillar: 'Operations'
  },
  {
    id: 'gov-pre-sales',
    name: 'Pre-Sales',
    tier: 'metis',
    notes: 'Bid management, solution architecture, and RFP engineering teams.',
    pillar: 'Commercial'
  },
  {
    id: 'gov-delivery',
    name: 'Delivery',
    tier: 'metis',
    notes: 'Consultants, engagement managers, and client delivery squads.',
    pillar: 'Operations'
  }
] as const

const GOVERNANCE_NAME_KEYS = new Map<string, GovernanceGroupSpec>(
  GOVERNANCE_GROUPS.map((g) => [normalizeGovernanceName(g.name), g])
)

export function normalizeGovernanceName(name: string): string {
  return name.normalize('NFKC').trim().toLowerCase().replace(/[\s_-]+/g, '-')
}

export function matchGovernanceGroup(name: string): GovernanceGroupSpec | null {
  return GOVERNANCE_NAME_KEYS.get(normalizeGovernanceName(name)) ?? null
}

export function governanceSortIndex(name: string): number {
  const key = normalizeGovernanceName(name)
  const idx = GOVERNANCE_GROUPS.findIndex((g) => normalizeGovernanceName(g.name) === key)
  return idx >= 0 ? idx : GOVERNANCE_GROUPS.length
}

/**
 * Idempotently ensure all 6 Mantu governance groups exist in the store.
 * Existing groups matching by id or normalized name are preserved untouched.
 */
export async function ensureGovernanceGroupsSeeded(
  store: Pick<OperatorStore, 'listGroups' | 'putGroup'>,
  now: number,
  actor: string
): Promise<{ created: GroupRow[]; existing: GroupRow[]; all: GroupRow[] }> {
  const existing = await store.listGroups()
  const byId = new Set(existing.map((g) => g.id))
  const byName = new Set(existing.map((g) => normalizeGovernanceName(g.name)))

  const created: GroupRow[] = []
  for (const spec of GOVERNANCE_GROUPS) {
    if (byId.has(spec.id) || byName.has(normalizeGovernanceName(spec.name))) continue
    const row: GroupRow = {
      id: spec.id,
      name: spec.name,
      tier: spec.tier,
      notes: spec.notes,
      created_at: now,
      created_by: actor
    }
    await store.putGroup(row)
    created.push(row)
  }
  const all = [...existing, ...created].sort((a, b) => {
    const diff = governanceSortIndex(a.name) - governanceSortIndex(b.name)
    return diff !== 0 ? diff : a.name.localeCompare(b.name)
  })
  return { created, existing, all }
}
