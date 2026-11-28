import { useEffect, useId, useState } from 'react'
import { ChevronRight, Cloud, Link2, MessageSquare, Plug } from 'lucide-react'
import { ClickUpMark } from '../../../components/brand/ClickUpMark'
import { PlaneMark } from '../../../components/brand/PlaneMark'
import { ManagedChip } from '../../../ui/ManagedChip'
import { Toggle } from '../../../ui/Toggle'
import type { ConnectionRowModel, ConnectionStatus } from './connections-view-model'

const CHIP: Record<ConnectionStatus, string> = {
  On: 'bg-[var(--cl-primary-soft)] text-[color:var(--cl-primary)]',
  'Needs review': 'bg-[var(--cl-primary-soft)] text-[color:var(--cl-foreground)]',
  Off: 'bg-[var(--cl-primary-soft)] text-[color:var(--cl-muted-foreground)]',
  Degraded: 'bg-[var(--cl-primary-soft)] text-[color:var(--cl-foreground)]',
  'Blocked by your organisation': 'bg-[var(--cl-primary-soft)] text-[color:var(--cl-destructive)]',
  'Managed by Operator': 'bg-[var(--cl-primary-soft)] text-[color:var(--cl-primary)]'
}

function RowIcon({ row }: { row: ConnectionRowModel }): JSX.Element {
  if (row.id === 'clickup') return <ClickUpMark size={16} />
  if (row.id === 'plane') return <PlaneMark size={16} />
  if (row.id === 'bidstack') return <MessageSquare size={16} aria-hidden="true" />
  if (row.kind === 'm365') return <Cloud size={16} aria-hidden="true" />
  if (row.kind === 'operator') return <Link2 size={16} aria-hidden="true" />
  return <Plug size={16} aria-hidden="true" />
}

/**
 * One connection: icon, name, status, scope switches, and a disclosure for the host, tools and Remove.
 * Operator rows have no Remove. The second Remove click is the one that calls back.
 */
export function ConnectionRow({
  row,
  coachOn,
  onAsk,
  onCoach,
  onRemove,
  detailsOpen = false
}: {
  row: ConnectionRowModel
  coachOn: boolean
  onAsk: (on: boolean) => void
  onCoach: (on: boolean) => void
  onRemove: () => void
  detailsOpen?: boolean
}): JSX.Element {
  const [open, setOpen] = useState(detailsOpen)
  const [confirming, setConfirming] = useState(false)
  const hintId = useId()
  useEffect(() => {
    if (detailsOpen) setOpen(true)
  }, [detailsOpen])
  return (
    <div className="flex flex-col gap-2 py-2" data-connection-id={row.id}>
      <div className="flex items-center gap-2">
        <span className="flex size-7 shrink-0 items-center justify-center text-[color:var(--cl-primary)]">
          <RowIcon row={row} />
        </span>
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-[color:var(--cl-foreground)]">
          {row.name}
        </span>
        <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${CHIP[row.status]}`}>
          {row.status}
        </span>
        <button
          type="button"
          className="no-drag cl-focus rounded-[8px] p-1 text-[color:var(--cl-muted-foreground)]"
          aria-expanded={open}
          aria-label={`Details for ${row.name}`}
          onClick={() => setOpen((value) => !value)}
        >
          <ChevronRight size={16} aria-hidden="true" className={open ? 'rotate-90' : ''} />
        </button>
      </div>
      {(row.ask || row.coach) && (
        <div className="flex flex-wrap items-center gap-3 pl-9">
          {row.ask && (
            <span className="flex items-center gap-2">
              <span className="text-[12px] text-[color:var(--cl-foreground)]">Ask</span>
              <Toggle
                label="Ask"
                ariaLabel={`${row.name}: Ask`}
                on={row.ask.on}
                disabled={row.ask.disabled}
                onChange={onAsk}
              />
            </span>
          )}
          {row.coach && (
            <span className="flex items-center gap-2">
              <span className="text-[12px] text-[color:var(--cl-foreground)]">Coach</span>
              <Toggle
                label="Coach"
                ariaLabel={`${row.name}: Coach`}
                on={coachOn}
                disabled={row.coach.disabled}
                onChange={onCoach}
                describedBy={row.coach.reason === 'coach-off' ? hintId : undefined}
              />
              {row.coach.reason === 'coach-off' && (
                <span id={hintId} className="text-[11px] text-[color:var(--cl-muted-foreground)]">
                  Coach is off
                </span>
              )}
              {row.coach.locked && <ManagedChip keys={['liveCoachSources']} k="liveCoachSources" />}
            </span>
          )}
        </div>
      )}
      {open && (
        <div className="flex flex-col gap-2 pl-9">
          {row.target && <p className="text-[12px] text-[color:var(--cl-muted-foreground)]">{row.target}</p>}
          <p className="text-[12px] text-[color:var(--cl-foreground)]">
            {row.tools.length > 0 ? row.tools.join(', ') : 'No tools yet.'}
          </p>
          {row.removable && !confirming && (
            <button
              type="button"
              className="no-drag cl-focus self-start text-[12px] text-[color:var(--cl-destructive)]"
              aria-label={`Remove ${row.name}`}
              onClick={() => setConfirming(true)}
            >
              Remove
            </button>
          )}
          {row.removable && confirming && (
            <span className="flex items-center gap-3">
              <button
                type="button"
                className="no-drag cl-focus text-[12px] text-[color:var(--cl-destructive)]"
                aria-label={`Remove ${row.name}`}
                onClick={onRemove}
              >
                Remove
              </button>
              <button
                type="button"
                className="no-drag cl-focus text-[12px] text-[color:var(--cl-foreground)]"
                aria-label={`Keep ${row.name}`}
                onClick={() => setConfirming(false)}
              >
                Keep
              </button>
            </span>
          )}
        </div>
      )}
    </div>
  )
}
