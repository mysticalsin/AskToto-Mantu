import { slug } from '../slug'
import { evidenceOf } from './adapt'
import { chronological, isAnalysed, type BrainDeliveryHealth, type CallInsight, type Evidence } from './types'

export type DeliveryStatus = 'at_risk' | 'watch' | 'healthy' | 'no_signals' | 'no_data'

export interface DeliverySignal {
  kind: BrainDeliveryHealth['kind']
  direction: BrainDeliveryHealth['direction']
  statement: string
  evidence: Evidence
}

export interface DeliveryHealth {
  status: DeliveryStatus
  /** The rule that produced the status, in words. */
  rule: string
  deliveryCalls: number
  analysedCalls: number
  signals: DeliverySignal[]
  counts: { escalation: number; scope_change: number; negative: number; positive: number }
}

export const DELIVERY_WINDOW = 3

/** Delivery health of one account from its analysed delivery calls (customer-delivery context, never people). */
export function deliveryHealth(accountSlug: string, calls: readonly CallInsight[]): DeliveryHealth {
  const mine = chronological(calls).filter((c) => c.category === 'delivery' && c.account && slug(c.account) === accountSlug)
  const analysed = mine.filter(isAnalysed)
  const base = { deliveryCalls: mine.length, analysedCalls: analysed.length }
  const empty = { escalation: 0, scope_change: 0, negative: 0, positive: 0 }
  if (analysed.length === 0) {
    return { status: 'no_data', rule: 'No delivery call of this account has been analysed yet.', signals: [], counts: empty, ...base }
  }
  const window = analysed.slice(-DELIVERY_WINDOW)
  const signals: DeliverySignal[] = window.flatMap((c) =>
    c.delivery.map((d) => ({ kind: d.kind, direction: d.direction, statement: d.statement, evidence: evidenceOf(c, d.quote) }))
  )
  const counts = {
    escalation: signals.filter((s) => s.kind === 'escalation').length,
    scope_change: signals.filter((s) => s.kind === 'scope_change').length,
    negative: signals.filter((s) => s.direction === 'negative').length,
    positive: signals.filter((s) => s.direction === 'positive').length
  }
  const lastTwo = analysed.slice(-2).flatMap((c) => c.delivery)
  const recentEscalation = lastTwo.some((d) => d.kind === 'escalation')
  if (recentEscalation) {
    return { status: 'at_risk', rule: 'An escalation was raised in one of the last two analysed delivery calls.', signals, counts, ...base }
  }
  if (counts.negative > counts.positive || counts.scope_change > 0) {
    return { status: 'watch', rule: `In the last ${DELIVERY_WINDOW} analysed delivery calls there are more negative than positive signals, or a scope change.`, signals, counts, ...base }
  }
  if (counts.positive > 0) {
    return { status: 'healthy', rule: `No escalation or scope change in the last ${DELIVERY_WINDOW} analysed delivery calls, and positive signals were recorded.`, signals, counts, ...base }
  }
  return { status: 'no_signals', rule: 'The analysed delivery calls recorded no health signals either way. That is not evidence of a healthy delivery.', signals, counts, ...base }
}
