import { useCallback, useState } from 'react'
import { CalendarDays, ChevronDown, ChevronUp } from 'lucide-react'
import type { DailyDigestSummary } from '@shared/meeting-workflows'
import { DailyDigestPanel } from '../DailyDigestPanel'
import { ConnectedQuickVoiceMemo } from '../ConnectedQuickVoiceMemo'

export function DailyDigestToggle(): JSX.Element {
  const [open, setOpen] = useState(false)
  const [digest, setDigest] = useState<DailyDigestSummary | null>(null)
  const [loading, setLoading] = useState(false)

  const loadDigest = useCallback(async () => {
    const api = window.toto?.meetingWorkflows
    if (!api || typeof api.getDailyDigest !== 'function') {
      setDigest(null)
      setLoading(false)
      return
    }
    setLoading(true)
    try {
      const next = await api.getDailyDigest()
      setDigest(next ?? null)
    } catch {
      setDigest(null)
    } finally {
      setLoading(false)
    }
  }, [])

  const toggle = useCallback(async () => {
    if (open) {
      setOpen(false)
      return
    }
    setOpen(true)
    await loadDigest()
  }, [open, loadDigest])

  const handleVoiceMemoSaved = useCallback(() => {
    if (open) void loadDigest()
  }, [open, loadDigest])

  return (
    <div className="mb-2">
      <div className="flex items-center gap-2">
        <button
          type="button"
          data-testid="daily-digest-toggle"
          onClick={() => void toggle()}
          className="no-drag focus-ring inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] border border-[var(--color-hair)] bg-[var(--color-chip-wash)] px-3 py-1 text-[12px] font-medium text-[color:var(--color-ink-2)] transition-colors hover:bg-[var(--color-re-fill-10)] hover:text-[color:var(--color-ink)]"
        >
          <CalendarDays size={13} aria-hidden="true" />
          <span>Today&apos;s Digest</span>
          {open ? <ChevronUp size={12} aria-hidden="true" /> : <ChevronDown size={12} aria-hidden="true" />}
        </button>
        <ConnectedQuickVoiceMemo onSaved={handleVoiceMemoSaved} />
      </div>
      {open && (
        <div className="mt-2">
          {loading && !digest ? (
            <div className="rounded-[var(--radius-md)] border border-[var(--color-hair-soft)] bg-[var(--color-chip-wash-quiet)] px-3 py-2 text-[12px] text-[color:var(--color-ink-3)]">
              Loading today&apos;s digest...
            </div>
          ) : digest ? (
            <DailyDigestPanel digest={digest} onChanged={() => void loadDigest()} />
          ) : (
            <div className="flex items-center justify-between gap-2 rounded-[var(--radius-md)] border border-[var(--color-hair-soft)] bg-[var(--color-chip-wash-quiet)] px-3 py-2 text-[12px] text-[color:var(--color-ink-3)]">
              <span>Could not load today&apos;s digest.</span>
              <button
                type="button"
                onClick={() => void loadDigest()}
                className="no-drag focus-ring rounded-[var(--radius-sm)] border border-[var(--color-hair)] bg-[var(--color-chip-wash)] px-2 py-0.5 text-[11px] font-medium text-[color:var(--color-ink-2)] transition-colors hover:bg-[var(--color-re-fill-10)] hover:text-[color:var(--color-ink)]"
              >
                Retry
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
