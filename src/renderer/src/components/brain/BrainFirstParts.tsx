import { AlertTriangle, ChevronRight, FileWarning } from 'lucide-react'
import type { BrainStatus, EntityKind } from '@shared/brain'
import type { AttentionItem, MeetingSummary, Settings } from '@shared/ipc'
import type { TimeSavedAssumptions } from '@shared/time-saved'
import { sortAttentionItems } from '../BrainRecordPage'
import { WeeklyBars } from '../BrainBars'
import { TimeSavedCard } from './TimeSavedCard'

// The top of the Intelligence tab, and what of it can be shown while the knowledge base is still being read.

function StatTile({ value, label }: { value: number | string; label: string }): JSX.Element {
  return (
    <div className="flex min-w-0 flex-1 flex-col items-center gap-0.5 rounded-xl border border-[var(--color-hair-soft)] bg-white/[0.02] px-2 py-2.5">
      <div className="font-ui text-[18px] font-semibold leading-none tracking-tight text-[color:var(--color-ink)]">
        {value}
      </div>
      <div className="text-[11px] font-medium uppercase tracking-wide text-[color:var(--color-ink-3)]">{label}</div>
    </div>
  )
}

/** FACTUAL: the KPI tiles. */
export function BrainTiles({ ingested, status }: { ingested: number; status: BrainStatus | null }): JSX.Element {
  return (
    <div className="flex gap-2">
      <StatTile value={ingested} label="Meetings" />
      <StatTile value={status?.people ?? 0} label="People" />
      <StatTile value={status?.accounts ?? 0} label="Accounts" />
      <StatTile value={status?.deals ?? 0} label="Deals" />
      <StatTile value={status?.edges ?? 0} label="Connections" />
    </div>
  )
}

/** Lint contradictions, AMBIGUOUS fields, and pins a later meeting disputed. Never auto-resolved; each row jumps
 *  straight to the entity's record page. Empty state is a single quiet line (not a panel): an empty queue is good
 *  news, not a gap to explain. Without `onOpenRecord` a record cannot be shown yet, so those rows are off. */
export function AttentionSection({
  items,
  onOpenRecord,
  onOpenMeeting
}: {
  items: AttentionItem[]
  onOpenRecord?: (kind: EntityKind, id: string) => void
  onOpenMeeting?: (file: string) => void
}): JSX.Element {
  return (
    <div>
      <div className="mb-1.5 flex items-center gap-1.5">
        <span className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[color:var(--color-ink-3)]">
          <AlertTriangle size={11} /> Attention
        </span>
        {items.length > 0 && (
          <span className="rounded-full bg-white/[0.08] px-1.5 py-px text-[11px] font-semibold text-[color:var(--color-ink-2)]">
            {items.length}
          </span>
        )}
      </div>
      {items.length === 0 ? (
        <div className="text-[12px] text-[color:var(--color-ink-3)]">Nothing needs a look right now.</div>
      ) : (
        <div className="flex flex-col gap-1 rounded-xl border border-[var(--color-hair-soft)] bg-white/[0.02] px-3 py-2.5">
          {sortAttentionItems(items)
            .slice(0, 8)
            .map((item, i) => (
              <button
                key={`${item.kind}:${item.entityKind ?? 'file'}:${item.id}:${i}`}
                type="button"
                // 'ingest_failed' has no entity to jump to (see AttentionItemSchema's doc comment)
                // Its `id` is the source filename, so it opens the transcript instead.
                onClick={() =>
                  item.kind === 'ingest_failed' ? onOpenMeeting?.(item.id) : onOpenRecord?.(item.entityKind!, item.id)
                }
                disabled={item.kind !== 'ingest_failed' && !onOpenRecord}
                className="no-drag focus-ring flex items-center gap-2 rounded-lg px-1.5 py-1 text-left enabled:hover:bg-white/[0.06]"
              >
                {item.kind === 'ingest_failed' && (
                  <FileWarning size={12} className="shrink-0 text-[color:var(--color-danger)]" />
                )}
                <span className="min-w-0 flex-1">
                  <span className="text-[12px] font-semibold text-[color:var(--color-ink)]">{item.label}</span>
                  <span className="block truncate text-[11px] text-[color:var(--color-ink-3)]">{item.detail}</span>
                </span>
                <ChevronRight size={13} className="shrink-0 text-[color:var(--color-ink-3)]" />
              </button>
            ))}
        </div>
      )}
    </div>
  )
}

/** Each part is null until it has arrived. Nothing is drawn for a brain that may turn out to be empty, so no
 *  zero or "nothing yet" line is ever replaced by the real value. A record needs the whole read, so none opens yet. */
export function BrainFirstParts({
  status,
  timeSaved,
  attention,
  meetings,
  onOpenMeeting,
  onOpenSettings
}: {
  status: BrainStatus | null
  timeSaved: { usageStats: Settings['usageStats']; assumptions: TimeSavedAssumptions } | null
  attention: AttentionItem[] | null
  meetings: MeetingSummary[] | null
  onOpenMeeting?: (file: string) => void
  onOpenSettings?: (tab?: 'intelligence') => void
}): JSX.Element | null {
  if (!status || status.meetings === 0) return null
  return (
    <>
      {timeSaved && <TimeSavedCard {...timeSaved} nextSteps={0} onAdjust={() => onOpenSettings?.('intelligence')} />}
      <BrainTiles ingested={status.meetings} status={status} />
      {attention && <AttentionSection items={attention} onOpenMeeting={onOpenMeeting} />}
      {meetings && (
        <div className="rounded-xl border border-[var(--color-hair-soft)] bg-white/[0.02] px-3 py-2.5">
          <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-[color:var(--color-ink-3)]">
            Meetings per week
          </div>
          <WeeklyBars meetings={meetings} />
        </div>
      )}
    </>
  )
}
