import { useCallback, useEffect, useMemo, useState } from 'react'
import { Network } from 'lucide-react'
import type { BrainStatus } from '@shared/brain'
import { InlineOrb } from '../AgentStatus'
import { WorkProgressMeter } from '../WorkProgressMeter'
import { describeMeetingIndexProgress } from '../work-progress'
import {
  applyStatusRead,
  brainStatusError,
  brainStatusIsWorking,
  createStatusSequencer,
  failStatusRead
} from '../brain-status-refresh'
import { countLabel } from './recall-view-helpers'

/** A failed or unreadable status poll. Short on purpose: the previous counts must not stay up. */
const STATUS_UNAVAILABLE = 'Status unavailable'

function readableBrain(st: BrainStatus | null): BrainStatus | null {
  if (!st) return null
  const counts = [st.meetings, st.people, st.accounts, st.deals]
  if (counts.some((count) => !Number.isFinite(count) || count < 0)) return null
  return st
}

function formatLastIndexedAt(at?: number): string {
  if (!at || !Number.isFinite(at) || at <= 0) return ''
  return new Date(at).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  })
}

/** History's Intelligence status. Counts while the poll works; a small unavailable state when it does not. */
export function GraphBar(): JSX.Element {
  const [brain, setBrain] = useState<BrainStatus | null>(null)
  const [statusError, setStatusError] = useState<string | null>(null)
  const statusSeq = useMemo(createStatusSequencer, [])
  const setBrainIfChanged = useCallback((next: BrainStatus | null): void => {
    setBrain((prev) => {
      if (prev === next) return prev
      if (prev === null || next === null) return next
      try {
        return JSON.stringify(prev) === JSON.stringify(next) ? prev : next
      } catch {
        return next
      }
    })
  }, [])
  const readStatus = useCallback((): void => {
    const token = statusSeq.begin()
    void window.toto
      .brainStatus()
      .then((st) => {
        const readable = readableBrain(st)
        applyStatusRead(statusSeq, token, readable, readable ? null : STATUS_UNAVAILABLE, {
          setStatus: setBrainIfChanged,
          setStatusError
        })
      })
      .catch(() => {
        failStatusRead(statusSeq, token, () => {
          setBrain(null)
          setStatusError(STATUS_UNAVAILABLE)
        })
      })
  }, [setBrainIfChanged, statusSeq])

  useEffect(() => {
    if (typeof document === 'undefined' || !document.hidden) readStatus()
  }, [readStatus])

  const liveRunning = !!brain?.live?.running
  const preparing = !!brain?.backfill?.preparing
  const brainWorking = brainStatusIsWorking(brain)
  useEffect(() => {
    const intervalMs = brainWorking ? 1000 : 5000
    let iv: ReturnType<typeof setInterval> | null = null
    const stopPolling = (): void => {
      if (iv !== null) {
        clearInterval(iv)
        iv = null
      }
    }
    const startPolling = (immediate: boolean): void => {
      if (iv !== null) return
      if (immediate) readStatus()
      iv = setInterval(readStatus, intervalMs)
    }
    const onVisibility = (): void => {
      if (typeof document !== 'undefined' && document.hidden) stopPolling()
      else startPolling(true)
    }
    if (typeof document === 'undefined' || !document.hidden) startPolling(false)
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility)
    }
    return () => {
      stopPolling()
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility)
      }
    }
  }, [brainWorking, readStatus])

  const backfilling = !!brain?.backfill?.running || preparing
  const livePending = brain?.live?.pending ?? 0
  const backfillFailed = brain?.backfill?.failed ?? 0
  const indexProgress = brain?.backfill ? describeMeetingIndexProgress(brain.backfill) : null
  const lastIndexed = formatLastIndexedAt(brain?.lastIndexedAt)
  const updating = brainWorking
  const displayError = statusError || brainStatusError(brain)
  return (
    <div className="rounded-xl border border-[var(--color-hair-soft)] bg-white/[0.03] px-3 py-2">
      <div className="min-w-0 text-[11px] text-[color:var(--color-ink-2)]">
        <div className="flex items-center gap-1.5">
          <Network size={12} className="shrink-0 text-[color:var(--color-accent-text)]" />
          {displayError ? (
            <span className="text-[var(--color-danger)]" role="status">
              {displayError}
            </span>
          ) : updating ? (
            <span aria-atomic="true" aria-live="polite">
              {backfilling && indexProgress
                ? indexProgress.label
                : liveRunning
                  ? `Updating Intelligence from ${livePending} new meeting${livePending === 1 ? '' : 's'}…`
                  : 'Updating…'}
            </span>
          ) : backfillFailed > 0 && indexProgress ? (
            <span className="text-[var(--color-danger)]" role="alert">
              {indexProgress.label}
            </span>
          ) : brain && brain.meetings > 0 ? (
            <>
              Intelligence · {countLabel(brain.meetings, 'meeting')} · {countLabel(brain.people, 'person', 'people')} ·{' '}
              {countLabel(brain.accounts, 'account')}
              {brain.deals > 0 ? ` · ${countLabel(brain.deals, 'deal')}` : ''}
            </>
          ) : null}
        </div>
        {lastIndexed && !displayError && !updating && (
          <div className="mt-0.5 text-[11px] text-[color:var(--color-ink-3)]">Last indexed {lastIndexed}</div>
        )}
        {updating && (
          <div className="mt-1.5 flex items-center gap-2">
            <InlineOrb kind="searching" />
            {backfilling && indexProgress && (
              <WorkProgressMeter
                active
                ariaLabel="Mantu Intelligence meeting index progress"
                className="min-w-0 flex-1"
                percent={indexProgress.percent}
                valueText={indexProgress.valueText}
              />
            )}
          </div>
        )}
      </div>
    </div>
  )
}
