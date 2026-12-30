import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, CalendarCheck, CalendarClock, CalendarX, HelpCircle, Minus, TrendingUp } from 'lucide-react'
import { type Band, type DealEntity, type EntityKind, VELOCITY_LABELS } from '@shared/brain'
import { DECISION_CATEGORY_LABELS, type DealDecision, type DealDecisionInput } from '@shared/brain-decision'
import { latestMeeting } from '@shared/latest'
import { TextButton } from './ui'
import { DealDecisionForm } from './DealDecisionForm'
import { formFromDecision, resultLabel } from '../lib/deal-decision-form'

/**
 * One deal row of the Brain dashboard: win-likelihood and velocity chips, the human Won/Lost/Reopen controls
 * and the recorded decision with its inline form. Split out of BrainView.tsx, which sits at its size ceiling.
 */

// 'mixed' status amber reuses the shared warning token; success/danger reuse the app's semantic
// tokens so the dashboard stays inside the frozen visual language.
export const MIXED_COLOR = 'var(--color-warn)'

const BAND_META: Record<Band, { label: string; color: string; Icon: typeof TrendingUp }> = {
  good: { label: 'On track', color: 'var(--color-success)', Icon: TrendingUp },
  mixed: { label: 'Mixed read', color: MIXED_COLOR, Icon: Minus },
  concerning: { label: 'At risk', color: 'var(--color-danger)', Icon: AlertTriangle }
}

// Colour and icon only: the label is VELOCITY_LABELS, the same words the record page's velocity select uses.
const VELOCITY_STYLE = {
  'hard-calendar-gate': { color: 'var(--color-success)', Icon: CalendarCheck },
  'soft-organizational-gate': { color: MIXED_COLOR, Icon: CalendarClock },
  'no-hard-date-found': { color: 'var(--color-ink-3)', Icon: CalendarX }
} as const

function Chip({
  label,
  color,
  Icon,
  title
}: {
  label: string
  color: string
  Icon: typeof TrendingUp
  title?: string
}): JSX.Element {
  return (
    <span
      title={title}
      className="inline-flex shrink-0 items-center gap-1 rounded-full bg-white/[0.05] px-2 py-0.5 text-[11px] font-semibold"
      style={{ color }}
    >
      <Icon size={11} strokeWidth={2.2} />
      {label}
    </span>
  )
}

export function DealRow({
  deal,
  decision,
  onSetOutcome,
  onSaveDecision,
  onOpenRecord,
  accountIdByName
}: {
  deal: DealEntity
  /** The recorded decision, already filtered to those that agree with deal.outcome. */
  decision: DealDecision | undefined
  onSetOutcome: (deal: DealEntity, outcome: 'open' | 'won' | 'lost') => void
  onSaveDecision: (deal: DealEntity, input: DealDecisionInput | null) => Promise<string | null>
  onOpenRecord: (kind: EntityKind, id: string) => void
  accountIdByName: Map<string, string>
}): JSX.Element {
  const band = deal.win_likelihood_band ? BAND_META[deal.win_likelihood_band] : null
  const vel = { label: VELOCITY_LABELS[deal.velocity.signal], ...VELOCITY_STYLE[deal.velocity.signal] }
  const last = latestMeeting(deal.meetings)
  const closed = deal.outcome !== 'open'
  const [formOpen, setFormOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const submitDecision = async (input: DealDecisionInput | null): Promise<void> => {
    setSaving(true)
    setSaveError(null)
    const err = await onSaveDecision(deal, input)
    setSaving(false)
    if (err) setSaveError(err)
    else setFormOpen(false)
  }
  // Won/Lost unmounts those buttons in favor of a Chip + "Reopen" — hand keyboard focus to Reopen
  // on that transition so it doesn't fall through to <body>. Guarded so it only fires on the actual
  // open→closed transition, not on initial mount of an already-closed deal.
  const reopenRef = useRef<HTMLButtonElement>(null)
  const wasClosedRef = useRef(closed)
  useEffect(() => {
    if (closed && !wasClosedRef.current) reopenRef.current?.focus()
    wasClosedRef.current = closed
  }, [closed])
  return (
    <div
      className={`flex flex-col gap-1 rounded-xl border border-[var(--color-hair-soft)] bg-white/[0.02] px-3 py-2 ${closed ? 'opacity-60' : ''}`}
    >
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1 truncate text-[13px] font-semibold text-[color:var(--color-ink)]">
          <button
            type="button"
            onClick={() => onOpenRecord('deal', deal.id)}
            className="no-drag focus-ring rounded hover:underline"
          >
            {deal.name}
          </button>
          {deal.account &&
            (accountIdByName.has(deal.account) ? (
              <button
                type="button"
                onClick={() => onOpenRecord('account', accountIdByName.get(deal.account)!)}
                className="no-drag focus-ring rounded font-normal text-[color:var(--color-ink-3)] hover:text-[color:var(--color-ink)] hover:underline"
              >
                {' '}
                · {deal.account}
              </button>
            ) : (
              <span className="font-normal text-[color:var(--color-ink-3)]"> · {deal.account}</span>
            ))}
        </div>
        {closed ? (
          <>
            <Chip
              label={decision ? resultLabel(decision.result) : deal.outcome === 'won' ? 'Won' : 'Lost'}
              color={deal.outcome === 'won' ? 'var(--color-success)' : 'var(--color-danger)'}
              Icon={deal.outcome === 'won' ? TrendingUp : AlertTriangle}
            />
            {/* Human closes the loop, human can reopen it — mirrors the ledger's kept/broken flow. */}
            <button
              type="button"
              ref={reopenRef}
              onClick={() => onSetOutcome(deal, 'open')}
              className="no-drag focus-ring shrink-0 rounded-full px-1.5 py-0.5 text-[11px] font-semibold text-[color:var(--color-ink-3)] hover:bg-white/10 hover:text-[color:var(--color-ink)]"
            >
              Reopen
            </button>
          </>
        ) : (
          <>
            {band ? (
              <Chip label={band.label} color={band.color} Icon={band.Icon} title={deal.band_evidence || undefined} />
            ) : (
              <Chip label="No read" color="var(--color-ink-3)" Icon={HelpCircle} />
            )}
            <Chip label={vel.label} color={vel.color} Icon={vel.Icon} title={deal.velocity.evidence || undefined} />
            {/* Outcome — never set by the LLM. A human marking a deal won/lost is the only writer. */}
            <span className="flex shrink-0 items-center gap-0.5">
              <button
                type="button"
                onClick={() => onSetOutcome(deal, 'won')}
                className="no-drag focus-ring rounded-full px-1.5 py-0.5 text-[11px] font-semibold text-[color:var(--color-ink-3)] hover:bg-white/10 hover:text-[var(--color-success)]"
              >
                Won
              </button>
              <button
                type="button"
                onClick={() => onSetOutcome(deal, 'lost')}
                className="no-drag focus-ring rounded-full px-1.5 py-0.5 text-[11px] font-semibold text-[color:var(--color-ink-3)] hover:bg-white/10 hover:text-[var(--color-danger)]"
              >
                Lost
              </button>
            </span>
          </>
        )}
      </div>
      <div className="flex items-center gap-3 text-[11px] text-[color:var(--color-ink-3)]">
        {deal.stage && <span className="min-w-0 flex-1 truncate">{deal.stage}</span>}
        <span className="shrink-0">
          {deal.meetings.length} meeting{deal.meetings.length === 1 ? '' : 's'}
          {last?.date ? ` · last ${new Date(last.date).toLocaleDateString()}` : ''}
        </span>
      </div>
      {decision && (
        <div className="text-[11px] text-[color:var(--color-ink-3)]">
          {resultLabel(decision.result)} on {decision.decided_on} · {DECISION_CATEGORY_LABELS[decision.reason_category]}
          : {decision.reason}
        </div>
      )}
      {formOpen ? (
        <DealDecisionForm
          dealName={deal.name}
          meetings={deal.meetings}
          initial={formFromDecision(decision)}
          hasDecision={!!decision}
          saving={saving}
          error={saveError}
          onSave={(input) => void submitDecision(input)}
          onClear={() => void submitDecision(null)}
          onCancel={() => {
            setFormOpen(false)
            setSaveError(null)
          }}
        />
      ) : (
        <div>
          <TextButton onClick={() => setFormOpen(true)}>{decision ? 'Edit decision' : 'Record decision'}</TextButton>
        </div>
      )}
      {!closed && deal.band_evidence && (
        <div className="truncate text-[11px] italic text-[color:var(--color-ink-3)]" title={deal.band_evidence}>
          “{deal.band_evidence}”
        </div>
      )}
    </div>
  )
}
