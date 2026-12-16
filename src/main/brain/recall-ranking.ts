/**
 * Pure two-tier recall ranking and budget shaping for Mantu Intelligence Brain recall.
 *
 * Clean-room design:
 *  - Expanded bilingual (FR/EN) business synonym table so queries in either language match
 *    stored receipts without extra model calls.
 *  - Quarter-bucket distinct-term coverage rerank: candidates covering more distinct query
 *    terms reliably outrank candidates that repeat a single term.
 *  - Soft 60-day `as_of` recency nudge bounded to [0.9, 1.1] so fresher facts break ties
 *    without overriding stronger lexical/subject matches.
 *  - Two-tier dual-list separation (`originals` vs `summaries`) with deterministic line-level
 *    budget trimming so verbatim quotes/commitments are never starved by standing entity recaps.
 */

import { scoreRecallBatchNative } from '../native-accel'

export const RECALL_SYNONYMS: Readonly<Record<string, readonly string[]>> = {
  // Risk & blockers
  risque: ['risk', 'risks', 'blocker'],
  risques: ['risk', 'risks', 'blocker'],
  risk: ['risque', 'risques', 'blocker'],
  risks: ['risque', 'risques', 'blocker'],
  blocage: ['blocker', 'blocked', 'bloker'],
  blocages: ['blocker', 'blocked'],
  blocker: ['blocage', 'blocked'],
  blocked: ['blocage', 'blocker'],
  // Security & compliance
  securite: ['security', 'soc2', 'iso'],
  security: ['securite', 'soc2', 'iso'],
  conformite: ['compliance', 'gdpr', 'rgpd'],
  compliance: ['conformite', 'gdpr', 'rgpd'],
  rgpd: ['gdpr', 'compliance', 'conformite'],
  gdpr: ['rgpd', 'compliance', 'conformite'],
  // Commitments & deliverables
  engagement: ['commitment', 'commitments', 'action'],
  engagements: ['commitment', 'commitments'],
  commitment: ['engagement', 'engagements'],
  commitments: ['engagement', 'engagements'],
  livrable: ['deliverable', 'deliverables', 'milestone'],
  livrables: ['deliverable', 'deliverables', 'milestone'],
  deliverable: ['livrable', 'livrables'],
  deliverables: ['livrable', 'livrables'],
  // Accounts & stakeholders
  client: ['account', 'customer'],
  clients: ['account', 'customer'],
  account: ['client', 'customer'],
  customer: ['client', 'account'],
  decideur: ['stakeholder', 'sponsor', 'buyer'],
  decideurs: ['stakeholder', 'stakeholders', 'sponsor', 'buyer'],
  stakeholder: ['decideur', 'decideurs', 'sponsor', 'buyer'],
  sponsor: ['decideur', 'stakeholder', 'buyer'],
  buyer: ['decideur', 'stakeholder', 'sponsor'],
  // Commercials, pricing, renewal
  tarif: ['pricing', 'price', 'rate', 'tjm'],
  tarifs: ['pricing', 'price', 'rate', 'tjm'],
  prix: ['pricing', 'price', 'rate', 'cost'],
  pricing: ['tarif', 'tarifs', 'prix', 'rate', 'tjm', 'margin'],
  price: ['tarif', 'tarifs', 'prix', 'pricing', 'rate'],
  rate: ['tarif', 'tarifs', 'tjm', 'pricing'],
  tjm: ['rate', 'pricing', 'tarif', 'tarifs'],
  marge: ['margin', 'profitability'],
  margin: ['marge', 'pricing'],
  budget: ['cost', 'costs', 'cout', 'couts', 'pricing', 'amount'],
  cost: ['cout', 'couts', 'budget', 'pricing'],
  costs: ['cout', 'couts', 'budget', 'pricing'],
  cout: ['cost', 'costs', 'budget', 'pricing'],
  couts: ['cost', 'costs', 'budget', 'pricing'],
  renouvellement: ['renewal', 'renew'],
  renewal: ['renouvellement', 'renew'],
  contrat: ['contract', 'contracts', 'msa', 'sow'],
  contrats: ['contract', 'contracts', 'msa', 'sow'],
  contract: ['contrat', 'contrats', 'msa', 'sow'],
  facture: ['invoice', 'invoices', 'billing'],
  factures: ['invoice', 'invoices', 'billing'],
  invoice: ['facture', 'factures', 'billing'],
  // Schedule & scope
  echeance: ['deadline', 'deadlines', 'timeline', 'date'],
  echeances: ['deadline', 'deadlines', 'timeline', 'date'],
  deadline: ['echeance', 'echeances', 'timeline'],
  deadlines: ['echeance', 'echeances', 'timeline'],
  planning: ['timeline', 'schedule', 'calendrier'],
  timeline: ['planning', 'schedule', 'deadline', 'echeance'],
  perimetre: ['scope', 'deliverable'],
  scope: ['perimetre', 'deliverable'],
  validation: ['approval', 'signoff', 'approved'],
  approval: ['validation', 'signoff', 'approved'],
  frein: ['objection', 'objections', 'concern', 'blocker'],
  freins: ['objection', 'objections', 'concern', 'blocker'],
  objection: ['frein', 'freins', 'concern', 'risk'],
  objections: ['frein', 'freins', 'concern', 'risk']
}

const TINY_STOPWORDS = new Set([
  'de',
  'le',
  'la',
  'les',
  'du',
  'au',
  'en',
  'et',
  'ou',
  'un',
  'in',
  'to',
  'is',
  'of',
  'on',
  'at',
  'an',
  'by',
  'or',
  'as'
])

const DEFAULT_RECENCY_HALF_LIFE_DAYS = 60
const DEFAULT_TWO_TIER_MAX_CHARS = 2200
const DEFAULT_MAX_ORIGINALS = 6
const DEFAULT_MAX_SUMMARIES = 3
const RRF_K = 60

export function editDistanceAtMost(a: string, b: string, maxDist: number): boolean {
  if (Math.abs(a.length - b.length) > maxDist) return false
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const curr = [i]
    let rowMin = i
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      const val = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost)
      curr[j] = val
      if (val < rowMin) rowMin = val
    }
    if (rowMin > maxDist) return false
    prev = curr
  }
  return prev[b.length] <= maxDist
}

/**
 * Soft `as_of` recency multiplier strictly bounded to [0.9, 1.1] using a 60-day exponential decay.
 * Breaks ties in favor of fresher evidence without ever letting a recent unrelated item outrank a
 * stronger older match. Missing or unparseable dates return 1.0 (neutral).
 */
export function recencyNudge(
  isoDate: string | undefined,
  nowMs = Date.now(),
  halfLifeDays = DEFAULT_RECENCY_HALF_LIFE_DAYS
): number {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}/.test(isoDate)) return 1
  if (!Number.isFinite(nowMs)) return 1
  const parsed = Date.parse(isoDate.slice(0, 10) + 'T00:00:00Z')
  if (!Number.isFinite(parsed)) return 1
  const ageDays = Math.max(0, (nowMs - parsed) / 86_400_000)
  const safeHalfLife =
    Number.isFinite(halfLifeDays) && halfLifeDays > 0 ? Math.max(1, halfLifeDays) : DEFAULT_RECENCY_HALF_LIFE_DAYS
  const decay = Math.exp(-ageDays / safeHalfLife)
  return 1 + 0.2 * (decay - 0.5)
}

export interface RecallScoreInput {
  textNorm: string
  subjectNorm: string
  rawTokens: readonly string[]
  date?: string
  temporalWindow?: { start: string; end: string } | null
  nowMs?: number
}

export interface RecallScoreOutput {
  score: number
  distinctCoverage: number
  coverageBucket: number
  subjectHit: boolean
  temporalHit: boolean
}

function tokenMatchesHaystack(token: string, hayNorm: string, hayWords: readonly string[]): number {
  if (!hayNorm) return 0
  if (hayNorm.includes(token)) return 1
  const syns = RECALL_SYNONYMS[token]
  if (syns) {
    for (const syn of syns) {
      if (hayNorm.includes(syn)) return 0.92
    }
  }
  if (token.length >= 5 && hayWords.some((w) => w.length >= 5 && editDistanceAtMost(token, w, 2))) {
    return 0.85
  }
  return 0
}

/**
 * Scores a single recall candidate with:
 *  - distinct raw-term coverage (so repeating one term cannot game multi-term queries),
 *  - quarter-bucket distinct coverage rerank (`Math.floor(coverage * 4)`),
 *  - subject/title hit bonus,
 *  - explicit temporal window bonus, and
 *  - soft 60-day recency tie-breaker.
 */
export function scoreRecallCandidate(input: RecallScoreInput): RecallScoreOutput {
  const { textNorm, subjectNorm, rawTokens, date = '', temporalWindow = null, nowMs = Date.now() } = input
  const temporalHit = Boolean(temporalWindow && date && date >= temporalWindow.start && date <= temporalWindow.end)
  const filtered = rawTokens.filter((t) => Boolean(t) && !TINY_STOPWORDS.has(t))
  const uniqueRaw = [...new Set(filtered.length > 0 ? filtered : rawTokens.filter(Boolean))]
  if (uniqueRaw.length === 0) {
    return {
      score: temporalHit ? 0.5 : 0,
      distinctCoverage: 0,
      coverageBucket: 0,
      subjectHit: false,
      temporalHit
    }
  }

  const textWords = textNorm ? textNorm.split(/\s+/).filter(Boolean) : []
  const subjectWords = subjectNorm ? subjectNorm.split(/\s+/).filter(Boolean) : []
  let weightedHits = 0
  let distinctHits = 0
  let subjectHit = false

  for (const tok of uniqueRaw) {
    const textHit = tokenMatchesHaystack(tok, textNorm, textWords)
    const subjHit = subjectNorm ? tokenMatchesHaystack(tok, subjectNorm, subjectWords) : 0
    if (subjHit > 0) subjectHit = true
    const best = Math.max(textHit, subjHit)
    if (best > 0) {
      distinctHits += 1
      weightedHits += best
    }
  }

  if (distinctHits === 0 && !temporalHit) {
    return { score: 0, distinctCoverage: 0, coverageBucket: 0, subjectHit: false, temporalHit: false }
  }

  const distinctCoverage = distinctHits / uniqueRaw.length
  const coverageBucket = Math.floor(distinctCoverage * 4)
  const baseLexical = weightedHits / uniqueRaw.length
  const bucketBonus = coverageBucket * 0.15
  const subjectBonus = subjectHit ? 0.22 : 0
  const temporalBonus = temporalHit ? 0.5 : 0
  const nudge = recencyNudge(date, nowMs)
  const rawScore = (baseLexical + bucketBonus + subjectBonus + temporalBonus) * nudge

  return {
    score: Math.round(rawScore * 1000) / 1000,
    distinctCoverage,
    coverageBucket,
    subjectHit,
    temporalHit
  }
}

export interface RecallBatchCandidate {
  textNorm: string
  subjectNorm: string
  date?: string
}

/**
 * Batch-score recall candidates via the Rust N-API accelerator when available, with exact-parity JS fallback.
 */
export function scoreRecallBatch(
  candidates: readonly RecallBatchCandidate[],
  rawTokens: readonly string[],
  opts?: { temporalWindow?: { start: string; end: string } | null; nowMs?: number }
): RecallScoreOutput[] {
  if (candidates.length === 0) return []
  const temporalWindow = opts?.temporalWindow ?? null
  const nowMs = opts?.nowMs ?? Date.now()
  const nativeOut = scoreRecallBatchNative(
    candidates.map((c) => ({
      textNorm: c.textNorm,
      subjectNorm: c.subjectNorm,
      date: c.date ?? ''
    })),
    rawTokens,
    temporalWindow,
    nowMs
  )
  if (nativeOut && nativeOut.length === candidates.length) return nativeOut
  return candidates.map((c) =>
    scoreRecallCandidate({
      textNorm: c.textNorm,
      subjectNorm: c.subjectNorm,
      rawTokens,
      date: c.date,
      temporalWindow,
      nowMs
    })
  )
}

export interface RrfRankable {
  id: string
  score: number
  coverageBucket: number
  subjectHit: boolean
}

/**
 * Two-pass Reciprocal Rank Fusion (k = 60) combining:
 *  - Pass 1 (coverage-first): quarter-bucket coverage descending, then score descending.
 *  - Pass 2 (subject/entity emphasis): subject hit first, then score descending.
 * Produces stable deterministic ordering where multi-term coverage and subject relevance reinforce each other.
 */
export function fuseTwoPassRrf<T extends RrfRankable>(
  candidates: readonly T[],
  k = RRF_K
): Array<T & { rrfScore: number }> {
  if (candidates.length === 0) return []
  const byCoverage = [...candidates].sort(
    (a, b) => b.coverageBucket - a.coverageBucket || b.score - a.score || a.id.localeCompare(b.id)
  )
  const bySubject = [...candidates].sort(
    (a, b) => Number(b.subjectHit) - Number(a.subjectHit) || b.score - a.score || a.id.localeCompare(b.id)
  )

  const rankCov = new Map<string, number>()
  const rankSubj = new Map<string, number>()
  byCoverage.forEach((item, idx) => rankCov.set(item.id, idx + 1))
  bySubject.forEach((item, idx) => rankSubj.set(item.id, idx + 1))

  return candidates
    .map((item) => {
      const r1 = rankCov.get(item.id) ?? candidates.length
      const r2 = rankSubj.get(item.id) ?? candidates.length
      const rrf = 1 / (k + r1) + 1 / (k + r2)
      return { ...item, rrfScore: Math.round(rrf * 10000) / 10000 }
    })
    .sort((a, b) => b.rrfScore - a.rrfScore || b.score - a.score || a.id.localeCompare(b.id))
}

export interface TwoTierRecallEntry {
  id: string
  tier: 'original' | 'summary'
  line: string
  sourceFiles?: readonly string[]
  date?: string
}

export type TwoTierRecallStatus = 'grounded' | 'partial' | 'empty'

export interface TwoTierRecallResult {
  originals: TwoTierRecallEntry[]
  summaries: TwoTierRecallEntry[]
  status: TwoTierRecallStatus
  block: string
}

function fitLinesToBudget(
  entries: readonly TwoTierRecallEntry[],
  header: string,
  budgetChars: number
): {
  kept: TwoTierRecallEntry[]
  rendered: string
} {
  if (entries.length === 0 || budgetChars <= header.length + 4) {
    return { kept: [], rendered: '' }
  }
  const kept: TwoTierRecallEntry[] = []
  const lines: string[] = [header]
  let used = header.length

  for (const entry of entries) {
    const bullet = `- ${entry.line.replace(/\s+/g, ' ').trim()}`
    const addition = 1 + bullet.length
    if (used + addition <= budgetChars) {
      kept.push(entry)
      lines.push(bullet)
      used += addition
    } else if (kept.length === 0) {
      const avail = budgetChars - used - 4
      if (avail >= 24) {
        kept.push(entry)
        lines.push(`${bullet.slice(0, avail).trimEnd()}...`)
      }
      break
    } else {
      break
    }
  }

  return { kept, rendered: kept.length > 0 ? lines.join('\n') : '' }
}

/**
 * Separates recalled entries into verbatim `originals` (quotes, commitments, risks, wins)
 * and standing `summaries` (entity mental models), trimming deterministically at line boundaries
 * so originals are prioritized first and unused budget rolls over cleanly to summaries.
 */
export function buildTwoTierRecallBlock(
  entries: readonly TwoTierRecallEntry[],
  opts?: {
    maxChars?: number
    maxOriginals?: number
    maxSummaries?: number
    originalsHeader?: string
    summariesHeader?: string
  }
): TwoTierRecallResult {
  const maxChars = Math.max(120, opts?.maxChars ?? DEFAULT_TWO_TIER_MAX_CHARS)
  const maxOriginals = opts?.maxOriginals ?? DEFAULT_MAX_ORIGINALS
  const maxSummaries = opts?.maxSummaries ?? DEFAULT_MAX_SUMMARIES
  const originalsHeader = opts?.originalsHeader ?? 'Top recalled memories (verified receipts, quotes, commitments):'
  const summariesHeader = opts?.summariesHeader ?? 'Hindsight Mental Models (standing entity synthesis):'

  const origPool = entries.filter((e) => e.tier === 'original').slice(0, maxOriginals)
  const sumPool = entries.filter((e) => e.tier === 'summary').slice(0, maxSummaries)

  // Originals get 68% of budget when summaries are also present, or 100% if no summaries exist.
  const origBudget = sumPool.length > 0 ? Math.floor(maxChars * 0.68) : maxChars
  const origFit = fitLinesToBudget(origPool, originalsHeader, origBudget)

  const sepChars = origFit.rendered ? 2 : 0
  const remainingBudget = Math.max(0, maxChars - origFit.rendered.length - sepChars)
  const sumFit = fitLinesToBudget(sumPool, summariesHeader, remainingBudget)

  // Always emit verified originals BEFORE standing entity summaries so downstream receipt parsers
  // (e.g. Live Coach B1..B4) prioritize cited verbatim facts over general entity recaps.
  const sections = [origFit.rendered, sumFit.rendered].filter(Boolean)
  const status: TwoTierRecallStatus =
    origFit.kept.length > 0 ? 'grounded' : sumFit.kept.length > 0 ? 'partial' : 'empty'

  return {
    originals: origFit.kept,
    summaries: sumFit.kept,
    status,
    block: sections.join('\n\n')
  }
}
