import { evidenceOf } from './adapt'
import { chronological, isAnalysed, type CallInsight, type Evidence } from './types'

export interface PictureFact {
  statement: string
  evidence: Evidence
}

export interface StakeholderRole {
  role: string
  stance: string
  evidence: Evidence
}

/** MEDDICC-style picture of a deal, merged across its analysed calls (latest statement wins), only from evidence. */
export interface DecisionPicture {
  /** False when no analysed call asked for the decision process (only the reduced on-device pass ran). */
  attempted: boolean
  roles: StakeholderRole[]
  criteria: PictureFact[]
  timeline: PictureFact | null
  budget: PictureFact | null
  pain: PictureFact | null
  metrics: PictureFact | null
}

const norm = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

export function decisionPicture(dealCalls: readonly CallInsight[]): DecisionPicture {
  const analysed = chronological(dealCalls.filter((c) => c.category === 'sales')).filter(isAnalysed)
  const roles = new Map<string, StakeholderRole>()
  const criteria = new Map<string, PictureFact>()
  const single: Record<'timeline' | 'budget' | 'pain' | 'metrics', PictureFact | null> = { timeline: null, budget: null, pain: null, metrics: null }
  for (const call of analysed) {
    const d = call.decision
    if (!d) continue
    for (const r of d.decision_makers) {
      const k = norm(r.role)
      if (k) roles.set(k, { role: r.role, stance: r.stance, evidence: evidenceOf(call, r.quote) })
    }
    for (const c of d.criteria) {
      const k = norm(c.statement)
      if (k) criteria.set(k, { statement: c.statement, evidence: evidenceOf(call, c.quote) })
    }
    for (const key of ['timeline', 'budget', 'pain', 'metrics'] as const) {
      const f = d[key]
      if (f) single[key] = { statement: f.statement, evidence: evidenceOf(call, f.quote) }
    }
  }
  return { attempted: analysed.some((c) => c.tier === 'full'), roles: [...roles.values()], criteria: [...criteria.values()], ...single }
}
