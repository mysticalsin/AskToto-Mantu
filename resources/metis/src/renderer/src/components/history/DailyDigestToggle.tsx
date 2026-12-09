import { useCallback, useState } from 'react'
import { CalendarDays, ChevronDown, ChevronUp } from 'lucide-react'
import type { DailyDigestSummary } from '@shared/meeting-workflows'
import { DailyDigestPanel } from '../DailyDigestPanel'
import { ConnectedQuickVoiceMemo } from '../ConnectedQuickVoiceMemo'

export function DailyDigestToggle(): JSX.Element {
  const [open, setOpen] = useState(false)
  const [digest, setDigest] = useState<DailyDigestSummary | null>(null)
  const [loading, setLoading] = useState(false)

  const toggle = useCallback(async () => {
    if (open) {
      setOpen(false)
      return
    }
    setOpen(true)
    const api = window.toto?.meetingWorkflows
    if (!api) return
    setLoading(true)
    try {
      const next = await api.getDailyDigest()
      setDigest(next)
    } catch {
      setDigest(null)
    } finally {
      setLoading(false)
    }
  }, [open])

  return (
    <div className="mb-2">
      <div className="flex items-center gap-2">
        <button
          type="button"
          data-testid="daily-digest-toggle"
          onClick={() => void toggle()}
          className="no-drag focus-ring inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] border border-[var(--color-hair)] bg-[var(--color-chip-wash)] px-3 py-1 text-[11.5px] font-medium text-[color:var(--color-ink-2)] transition-colors hover:bg-[var(--color-re-fill-10)] hover:text-[color:var(--color-ink)]"
        >
          <CalendarDays size={13} aria-hidden="true" />
          <span>Today&apos;s Digest</span>
          {open ? <ChevronUp size={12} aria-hidden="true" /> : <ChevronDown size={12} aria-hidden="true" />}
        </button>
        <ConnectedQuickVoiceMemo />
      </div>
      {open && (
        <div className="mt-2">
          {loading && !digest ? (
            <div className="rounded-[var(--radius-md)] border border-[var(--color-hair-soft)] bg-[var(--color-chip-wash-quiet)] px-3 py-2 text-[11.5px] text-[color:var(--color-ink-3)]">
              Loading today&apos;s digest...
            </div>
          ) : digest ? (
            <DailyDigestPanel digest={digest} />
          ) : null}
        </div>
      )}
    </div>
  )
}
