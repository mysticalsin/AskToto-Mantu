import { useMemo } from 'react'
import { deliveryHealth, type DeliveryStatus } from '../../lib/opportunity/deliveryHealth'
import { slug } from '../../lib/slug'
import type { CallInsight } from '../../lib/opportunity/types'
import { CoverageNote, EmptyNote, EvidenceLine, Pill, SectionTitle } from './parts'
import { card } from './style'

const STATUS: Record<DeliveryStatus, { tone: 'good' | 'warn' | 'bad' | 'neutral'; label: string }> = {
  at_risk: { tone: 'bad', label: 'At risk' },
  watch: { tone: 'warn', label: 'Watch' },
  healthy: { tone: 'good', label: 'Healthy' },
  no_signals: { tone: 'neutral', label: 'No signals' },
  no_data: { tone: 'neutral', label: 'No delivery call analysed' }
}
const KIND: Record<string, string> = { escalation: 'Escalation', satisfaction: 'Satisfaction', scope_change: 'Scope change', risk: 'Risk', praise: 'Praise' }

/** Delivery health of one account, from its analysed delivery calls. Customer context only, never people. */
export function DeliveryHealthPanel({ accountSlug, calls }: { accountSlug: string; calls: readonly CallInsight[] }) {
  const h = useMemo(() => deliveryHealth(accountSlug, calls), [accountSlug, calls])
  const mine = calls.filter((c) => c.category === 'delivery' && c.account && slug(c.account) === accountSlug)
  const s = STATUS[h.status]
  return (
    <div className={card} aria-label="Delivery health">
      <SectionTitle>Delivery health</SectionTitle>
      <div className="flex flex-wrap items-center gap-2">
        <Pill tone={s.tone}>{s.label}</Pill>
        {h.deliveryCalls > 0 && (
          <span className="text-xs text-white/45">
            {h.analysedCalls} of {h.deliveryCalls} delivery call{h.deliveryCalls === 1 ? '' : 's'} analysed
          </span>
        )}
      </div>
      <p className="mt-2 text-xs leading-relaxed text-white/50">Rule: {h.rule}</p>
      {h.status === 'no_data' && mine.length === 0 && (
        <div className="mt-3">
          <EmptyNote>No kickoff, status, steering, support or retrospective call is recorded for this account.</EmptyNote>
        </div>
      )}
      {h.signals.length > 0 && (
        <ul className="mt-4 space-y-3">
          {h.signals.map((sig) => (
            <li key={sig.evidence.meeting + sig.evidence.quote} className="rounded-lg border border-white/5 bg-black/20 p-3">
              <div className="flex flex-wrap items-center gap-2">
                <Pill tone={sig.direction === 'negative' ? 'bad' : sig.direction === 'positive' ? 'good' : 'neutral'}>{KIND[sig.kind]}</Pill>
                <span className="text-sm text-white/80">{sig.statement}</span>
              </div>
              <div className="mt-2">
                <EvidenceLine evidence={sig.evidence} />
              </div>
            </li>
          ))}
        </ul>
      )}
      {mine.length > 0 && (
        <div className="mt-3">
          <CoverageNote calls={mine} />
        </div>
      )}
    </div>
  )
}
