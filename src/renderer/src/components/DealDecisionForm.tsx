import { useState } from 'react'
import { Check, X } from 'lucide-react'
import type { MeetingRef } from '@shared/brain'
import type { DealDecisionInput } from '@shared/brain-decision'
import { DECISION_CATEGORY_LABELS } from '@shared/brain-decision'
import { OBJECTION_CATEGORIES } from '@shared/brain-opportunity'
import { coachDay } from '@shared/live-coach/coach-day'
import { Chip, TextButton } from './ui'
import {
  RESULT_OPTIONS,
  reasonCharsLeft,
  validateDecisionForm,
  type DecisionCategory,
  type DecisionFormState
} from '../lib/deal-decision-form'

const FIELD =
  'no-drag focus-ring rounded-lg border border-[var(--color-hair-soft)] bg-white/[0.03] px-2 py-1 text-[12px] text-[color:var(--color-ink)]'
const LABEL = 'flex flex-col gap-1 text-[11px] text-[color:var(--color-ink-3)]'

/** Record or clear how a deal ended. Presentational: the parent owns the IPC call, `saving` and `error`. */
export function DealDecisionForm({
  dealName,
  meetings,
  initial,
  hasDecision,
  saving,
  error,
  onSave,
  onClear,
  onCancel
}: {
  dealName: string
  meetings: MeetingRef[]
  initial: DecisionFormState
  hasDecision: boolean
  saving: boolean
  error: string | null
  onSave: (input: DealDecisionInput) => void
  onClear: () => void
  onCancel: () => void
}): JSX.Element {
  const [f, setF] = useState<DecisionFormState>(initial)
  const set = (patch: Partial<DecisionFormState>): void => setF((prev) => ({ ...prev, ...patch }))
  const v = validateDecisionForm(f)
  const left = reasonCharsLeft(f.reason)
  const toggle = (file: string): void =>
    set({ evidence: f.evidence.includes(file) ? f.evidence.filter((x) => x !== file) : [...f.evidence, file] })
  // Show a client-side problem only once the user has filled the fields it could be about.
  const clientError = !v.ok && f.result && f.category && f.reason.trim() ? v.error : null
  return (
    <form
      aria-label={`Record decision for ${dealName}`}
      onSubmit={(e) => {
        e.preventDefault()
        if (v.ok && !saving) onSave(v.input)
      }}
      className="mt-1 flex flex-col gap-2 rounded-lg border border-[var(--color-hair-soft)] bg-white/[0.03] px-3 py-2.5"
    >
      <div className="grid grid-cols-2 gap-2">
        <label className={LABEL}>
          Result
          <select
            value={f.result}
            onChange={(e) => set({ result: e.target.value as DecisionFormState['result'] })}
            className={FIELD}
          >
            <option value="">Choose</option>
            {RESULT_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <label className={LABEL}>
          Main reason
          <select
            value={f.category}
            onChange={(e) => set({ category: e.target.value as DecisionCategory | '' })}
            className={FIELD}
          >
            <option value="">Choose</option>
            {OBJECTION_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {DECISION_CATEGORY_LABELS[c]}
              </option>
            ))}
          </select>
        </label>
        <label className={LABEL}>
          Decided on
          <input
            type="date"
            value={f.decidedOn}
            onChange={(e) => set({ decidedOn: e.target.value })}
            className={FIELD}
          />
        </label>
        <label className={LABEL}>
          Opened on (optional)
          <input type="date" value={f.openedOn} onChange={(e) => set({ openedOn: e.target.value })} className={FIELD} />
        </label>
      </div>
      <label className={LABEL}>
        <span className="flex items-baseline justify-between">
          Why
          <span className={left < 0 ? 'text-[var(--color-danger)]' : undefined}>{left} left</span>
        </span>
        <textarea
          value={f.reason}
          onChange={(e) => set({ reason: e.target.value })}
          rows={3}
          className={`${FIELD} resize-none`}
        />
      </label>
      {meetings.length > 0 && (
        <fieldset className="flex flex-col gap-1 text-[11px] text-[color:var(--color-ink-3)]">
          <legend className="mb-1">Meetings that show it (optional)</legend>
          {meetings.map((m) => (
            <label key={m.file} className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={f.evidence.includes(m.file)}
                onChange={() => toggle(m.file)}
                className="no-drag"
              />
              <span className="truncate">
                {m.title || m.file}
                {m.date ? ` · ${coachDay(m.date).slice(0, 10)}` : ''}
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {(error || clientError) && (
        <div role="alert" className="text-[11px] text-[var(--color-danger)]">
          {error ?? clientError}
        </div>
      )}
      <div className="flex items-center gap-1">
        <Chip variant="accent" onClick={() => v.ok && onSave(v.input)} disabled={!v.ok || saving}>
          <Check size={12} /> {saving ? 'Saving' : 'Save'}
        </Chip>
        <TextButton onClick={onCancel} disabled={saving}>
          <X size={11} /> Cancel
        </TextButton>
        {hasDecision && (
          <TextButton onClick={onClear} disabled={saving}>
            Clear decision
          </TextButton>
        )}
      </div>
    </form>
  )
}
