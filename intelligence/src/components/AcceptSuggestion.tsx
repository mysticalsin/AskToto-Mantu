import { useState } from 'react'

interface Props {
  entityKind: 'person' | 'account' | 'deal'
  entityId: string
  field: string
  /** The pending value the reviewer is looking at. Dismiss sends it so the host refuses a dismissal of a value that
   *  changed since. Accept does not send it. */
  expectedValue?: unknown
}

type Decision = 'accept' | 'dismiss'

/** The brain:field-decision payload for one click. */
export function decisionPayload({ entityKind, entityId, field, expectedValue }: Props, decision: Decision) {
  return {
    entityKind,
    entityId,
    field,
    decision,
    ...(decision === 'dismiss' && expectedValue !== undefined ? { expectedValue } : {})
  }
}

/**
 * Compact Accept / Dismiss affordance for one already-`extracted` provenance field (dashboard suggestion
 * accept/dismiss — deferred CRM pattern 3). Rendered by DealView/AccountsView/PeopleView's own Row
 * next to a field whose `field_state[field] === 'extracted'` (see brainAdapter.ts's fieldState()).
 *
 * Accept pins the value unchanged. Dismiss (feature 001, specs/001-dismiss-field-suggestion) rejects it: the host
 * remembers the value as dismissed for this field, blanks it, and never suggests it again.
 *
 * On success the correction-engine's markBrainChanged bump reaches this view on the next
 * useDashboardData revision poll (~2s) — no local data mutation here; the field simply drops out of
 * `field_state` once the reload lands, and this button disappears with it. Until then it stays pending: a second
 * click would be refused, and say "failed" about a value that was taken.
 */
export function AcceptSuggestion(props: Props) {
  const [status, setStatus] = useState<'idle' | 'pending' | 'error'>('idle')

  async function decide(decision: Decision) {
    if (!window.intelligence) return
    setStatus('pending')
    try {
      const r = await window.intelligence.fieldDecision(decisionPayload(props, decision))
      if (!r.ok) setStatus('error')
    } catch {
      setStatus('error')
    }
  }

  return (
    <span className="inline-flex items-center gap-1">
      <button
        onClick={() => decide('accept')}
        disabled={status === 'pending'}
        title="Extracted from a meeting, not yet reviewed — accept to confirm it."
        className={[
          'rounded-full border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5',
          'text-xs font-semibold uppercase tracking-wide text-emerald-300',
          'transition-colors hover:bg-emerald-500/20 disabled:opacity-40'
        ].join(' ')}
      >
        {status === 'pending' ? '…' : 'Accept'}
      </button>
      <button
        onClick={() => decide('dismiss')}
        disabled={status === 'pending'}
        title="Not right? Dismiss it. It will not be suggested again for this field."
        className={[
          'rounded-full border border-white/15 bg-white/5 px-1.5 py-0.5',
          'text-xs font-semibold uppercase tracking-wide text-slate-300',
          'transition-colors hover:bg-white/10 disabled:opacity-40'
        ].join(' ')}
      >
        Dismiss
      </button>
      {status === 'error' && <span className="text-xs text-rose-300">failed</span>}
    </span>
  )
}
