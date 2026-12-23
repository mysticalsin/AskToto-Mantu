import { shortDate } from '../dates.ts'
import type { Deal } from '../../types/data'
import { evidenceOf } from './adapt'
import { chronological, isAnalysed, type CallInsight, type Evidence } from './types'

/** Visible, fixed thresholds: the rule is explained to the user, never hidden behind a score. */
export const RISK_HIGH_AT = 5
export const RISK_MEDIUM_AT = 3
export const COOLING_DAYS = 14
export const COLD_DAYS = 21

export interface RiskFactor {
  id: 'objections' | 'next-step' | 'competitor' | 'signals' | 'economic-buyer' | 'quiet' | 'band' | 'broken'
  points: number
  label: string
  /** The competitor the factor is about, when it is one. */
  subject?: string
  /** The rule, in words, so a reader can check it against the evidence. */
  rule: string
  evidence: Evidence[]
}

export interface NextBestAction {
  id: 'no-evidence' | 'next-step' | 'objection' | 'economic-buyer' | 'competitor' | 'commitment' | 'quiet' | 'momentum'
  action: string
  rule: string
  evidence: Evidence[]
}

export interface DealAssessment {
  level: 'high' | 'medium' | 'low' | 'unknown' | 'closed'
  points: number
  factors: RiskFactor[]
  action: NextBestAction | null
  analysedCalls: number
  totalCalls: number
}

const daysBetween = (fromISO: string, now: number): number | null => {
  const t = Date.parse(fromISO)
  return Number.isNaN(t) ? null : Math.floor((now - t) / 86_400_000)
}

type Deal0 = Pick<Deal, 'outcome' | 'win_likelihood_band' | 'commitments' | 'meetings'>

/**
 * Risk and next best action for one deal, derived only from its analysed calls and ledger. Every factor names its
 * rule and cites the call and quote behind it; with no analysed call there is no assessment ('unknown').
 */
export function assessDeal(deal: Deal0, dealCalls: readonly CallInsight[], now: number): DealAssessment {
  const calls = chronological(dealCalls.filter((c) => c.category === 'sales'))
  const analysed = calls.filter(isAnalysed)
  const base = { analysedCalls: analysed.length, totalCalls: calls.length }
  if (deal.outcome !== 'open') return { level: 'closed', points: 0, factors: [], action: null, ...base }
  if (analysed.length === 0) {
    return {
      level: 'unknown',
      points: 0,
      factors: [],
      ...base,
      action: {
        id: 'no-evidence',
        action: 'No call of this deal has been analysed yet',
        rule: 'Risk and next best action need at least one call analysed by the opportunity pass. Calls recorded before it existed are analysed when they are re-indexed.',
        evidence: []
      }
    }
  }

  const latest = analysed[analysed.length - 1]
  const recent = analysed.slice(-2)
  const factors: RiskFactor[] = []

  const open = latest.objections.filter((o) => o.resolved === 'open')
  const partly = latest.objections.filter((o) => o.resolved === 'partly')
  if (open.length + partly.length > 0) {
    factors.push({
      id: 'objections',
      points: Math.min(4, 2 * open.length + partly.length),
      label: `${open.length} open and ${partly.length} partly resolved objection${open.length + partly.length === 1 ? '' : 's'}`,
      rule: 'Latest analysed call: +2 for each open objection, +1 for each partly resolved one, capped at 4.',
      evidence: [...open, ...partly].map((o) => evidenceOf(latest, o.quote))
    })
  }

  const agreed = latest.nextSteps.filter((s) => s.agreed)
  const dated = agreed.filter((s) => s.date.trim() !== '')
  if (latest.status !== 'skipped_no_provider' && dated.length === 0) {
    factors.push({
      id: 'next-step',
      points: agreed.length > 0 ? 1 : 2,
      label: agreed.length > 0 ? 'Next step agreed but without a date' : 'No next step agreed on the latest call',
      rule: 'Latest analysed call: +2 when no next step was agreed, +1 when one was agreed without a date.',
      evidence: latest.nextSteps.map((s) => evidenceOf(latest, s.quote))
    })
  }

  const rivals = recent.flatMap((c) => c.competitors.map((k) => ({ c, k })))
  const preferred = rivals.filter((r) => r.k.position === 'preferred')
  const incumbent = rivals.filter((r) => r.k.position === 'incumbent')
  if (preferred.length + incumbent.length > 0) {
    factors.push({
      id: 'competitor',
      points: preferred.length > 0 ? 2 : 1,
      subject: (preferred[0] ?? incumbent[0]).k.name,
      label: preferred.length > 0 ? `${preferred[0].k.name} is preferred` : `${incumbent[0].k.name} is the incumbent`,
      rule: 'Last two analysed calls: +2 when a competitor is the preferred option, +1 when one is the incumbent.',
      evidence: [...preferred, ...incumbent].map((r) => evidenceOf(r.c, r.k.quote))
    })
  }

  const risks = latest.signals.filter((s) => s.kind === 'risk')
  const buying = latest.signals.filter((s) => s.kind === 'buying')
  if (risks.length >= 2 && risks.length > buying.length) {
    factors.push({
      id: 'signals',
      points: 1,
      label: `${risks.length} risk signals against ${buying.length} buying signals`,
      rule: 'Latest analysed call: +1 when it has at least two risk signals and more risk than buying signals.',
      evidence: risks.map((s) => evidenceOf(latest, s.quote))
    })
  }

  const attemptedDecision = analysed.some((c) => c.tier === 'full')
  const hasBuyer = analysed.some((c) => c.decision?.decision_makers.some((d) => d.stance === 'economic_buyer'))
  if (attemptedDecision && !hasBuyer) {
    factors.push({
      id: 'economic-buyer',
      points: 1,
      label: 'No economic buyer identified',
      rule: 'Across analysed calls: +1 when no call names who holds the budget decision.',
      evidence: []
    })
  }

  const lastMeeting = [...deal.meetings].map((m) => m.date).sort().pop() ?? latest.date
  const quiet = daysBetween(lastMeeting, now)
  if (quiet !== null && quiet >= COOLING_DAYS) {
    factors.push({
      id: 'quiet',
      points: quiet >= COLD_DAYS ? 2 : 1,
      label: `${quiet} days since the last meeting`,
      rule: `+1 from ${COOLING_DAYS} days without a meeting, +2 from ${COLD_DAYS}.`,
      evidence: []
    })
  }

  if (deal.win_likelihood_band === 'concerning') {
    factors.push({
      id: 'band',
      points: 2,
      label: 'Win likelihood graded concerning',
      rule: '+2 when the brain graded this deal concerning (qualitative grade, not a probability).',
      evidence: []
    })
  }

  const broken = (deal.commitments ?? []).filter((c) => c.status === 'broken')
  if (broken.length > 0) {
    factors.push({
      id: 'broken',
      points: Math.min(2, broken.length),
      label: `${broken.length} broken commitment${broken.length === 1 ? '' : 's'}`,
      rule: '+1 for each broken commitment on the deal ledger, capped at 2.',
      evidence: broken.map((c) => ({ meeting: c.meeting, date: c.date, title: '', quote: c.quote || c.text }))
    })
  }

  const points = factors.reduce((n, f) => n + f.points, 0)
  const level = points >= RISK_HIGH_AT ? 'high' : points >= RISK_MEDIUM_AT ? 'medium' : 'low'

  return { level, points, factors, action: nextBestAction(deal, latest, factors, quiet), ...base }
}

/** First matching rule wins; the order is the priority and is the same for every deal. */
function nextBestAction(deal: Deal0, latest: CallInsight, factors: RiskFactor[], quiet: number | null): NextBestAction {
  const has = (id: RiskFactor['id']): RiskFactor | undefined => factors.find((f) => f.id === id)
  const nextStep = has('next-step')
  if (nextStep) {
    return {
      id: 'next-step',
      action: 'Get a dated next step agreed before you hang up',
      rule: `The latest analysed call (${shortDate(latest.date)}) ended without an agreed, dated next step.`,
      evidence: nextStep.evidence
    }
  }
  const open = latest.objections.find((o) => o.resolved === 'open')
  if (open) {
    return {
      id: 'objection',
      action: `Resolve the open ${open.category} objection: "${open.objection}"`,
      rule: `An objection raised on ${shortDate(latest.date)} is still open.`,
      evidence: [evidenceOf(latest, open.quote)]
    }
  }
  if (has('economic-buyer')) {
    return {
      id: 'economic-buyer',
      action: 'Ask who signs off and ask for a conversation with them',
      rule: 'No analysed call identifies the economic buyer.',
      evidence: []
    }
  }
  const comp = has('competitor')
  if (comp) {
    return {
      id: 'competitor',
      action: `Ask what they value most in ${comp.subject} and where it falls short`,
      rule: 'A competitor is the preferred option or the incumbent.',
      evidence: comp.evidence
    }
  }
  const mine = (deal.commitments ?? []).find((c) => c.status === 'open' && /^(you|me)$/i.test(c.by.trim()))
  if (mine) {
    return {
      id: 'commitment',
      action: `Deliver what you promised: ${mine.text}`,
      rule: 'You have an open commitment on this deal.',
      evidence: [{ meeting: mine.meeting, date: mine.date, title: '', quote: mine.quote || mine.text }]
    }
  }
  if (quiet !== null && quiet >= COOLING_DAYS) {
    return {
      id: 'quiet',
      action: `Re-engage: it has been ${quiet} days since the last meeting`,
      rule: `No meeting for ${COOLING_DAYS} days or more.`,
      evidence: []
    }
  }
  return {
    id: 'momentum',
    action: 'Confirm the agreed next step in writing and keep the date',
    rule: 'Nothing else stands out on the latest analysed call.',
    evidence: []
  }
}
