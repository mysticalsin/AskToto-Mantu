import { useCallback, useEffect, useRef, useState } from 'react'
import type { DashboardData } from '../types/data'
import {
  brainStatusIsWorking,
  READ_AGAIN_AFTER_FAILURE_MS,
  startSingleFlightStatusPolling,
  shouldReloadForBrainStatus,
  type BrainStatusSnapshot
} from './status-refresh'
import { INTELLIGENCE_STATUS_UNAVAILABLE_COPY } from './intelligence-update'

interface State {
  data: DashboardData | null
  loading: boolean
  /** Fatal: there is nothing to show. The view is replaced by the error. */
  error: string | null
  /**
   * Non-fatal: `data` is the last good snapshot and a REFRESH failed.
   *
   * Keeping the last snapshot on screen is deliberate — one IPC hiccup must not blank a dashboard
   * someone is reading. But it used to be kept SILENTLY (`error: prev.data ? null : err.message`),
   * so a bridge that died stayed dead while the page went on presenting figures as current. Numbers
   * that stopped updating have to say so, or they are worse than no numbers.
   */
  stale: string | null
}

/**
 * Data source, in preference order:
 *  1. Embedded in Métis (the Mantu Intelligence window): window.intelligence.getData() reads the
 *     live brain over IPC (decrypted in the main process) and the adapter reshapes it.
 *  2. Standalone/dev: the generated data.json from /public (placeholder or a manual vault build).
 */
export function useDashboardData(): State & {
  status: BrainStatusSnapshot | null
  refreshStatus: () => Promise<BrainStatusSnapshot | null>
  reload: () => void
} {
  const [state, setState] = useState<State>({ data: null, loading: true, error: null, stale: null })
  const [status, setStatus] = useState<BrainStatusSnapshot | null>(null)
  const refreshStatusRef = useRef<() => Promise<BrainStatusSnapshot | null>>(async () => null)
  const reloadRef = useRef<() => void>(() => {})
  const refreshStatus = useCallback(() => refreshStatusRef.current(), [])
  const reload = useCallback(() => reloadRef.current(), [])

  useEffect(() => {
    let cancelled = false
    let requestId = 0
    let lastLoadAt = 0
    // The first read brings the revision it shows, so only a status that says something else needs another read.
    let firstRead = true
    let lastRevision: number | undefined
    let failedAt = Infinity
    const fromBrain = async (): Promise<DashboardData> => {
      const { brainToDashboard } = await import('./brainAdapter')
      const brain = await window.intelligence!.getData()
      lastRevision ??= brain.index.revision
      return brainToDashboard(brain)
    }
    const fromFile = async (): Promise<DashboardData> => {
      // Inside Electron (file:// bundle) the preload MUST be present — a missing window.intelligence
      // there is a wiring failure, and silently serving a baked-in data.json would present stale
      // vault numbers as current. Fail loudly instead; the file path is for standalone/dev only.
      if (window.location.protocol === 'file:') {
        throw new Error('Live brain bridge unavailable (preload failed). Refusing to show stale bundled data.')
      }
      const res = await fetch(`${import.meta.env.BASE_URL}data.json`)
      if (!res.ok) throw new Error(`Failed to load data.json (${res.status})`)
      const json = await res.json()
      // A data.json generated against an older schema crashes each view with an opaque TypeError
      // deep in a useMemo. Check the top-level contract here instead, so a stale file fails once,
      // loudly, with the fix in the message.
      for (const k of [
        'deals', 'people', 'accounts', 'meetings_feed', 'coaching_insights', 'account_graph',
        'account_summaries', 'sector_summaries', 'status', 'warnings', 'ingest_errors'
      ]) {
        if (!(k in json)) {
          throw new Error(`data.json is stale: missing "${k}". Rebuild it with intelligence/scripts/build-data.mjs.`)
        }
      }
      return json as DashboardData
    }
    const load = (): void => {
      const myId = ++requestId
      lastLoadAt = Date.now()
      failedAt = Infinity
      ;(window.intelligence ? fromBrain() : fromFile())
        .then((data) => {
          if (!cancelled && myId === requestId) setState({ data, loading: false, error: null, stale: null })
        })
        .catch((err: Error) => {
          if (cancelled || myId !== requestId) return
          failedAt = Date.now()
          setState((prev) => ({
            data: prev.data,
            loading: false,
            // With no snapshot to fall back on this is fatal and replaces the view. With one, keep
            // showing it and mark it stale rather than discarding the failure.
            error: prev.data ? null : err.message,
            stale: prev.data ? err.message : null
          }))
        })
        .finally(() => {
          firstRead = false
        })
    }
    reloadRef.current = () => {
      setState((prev) => (prev.data ? prev : { data: null, loading: true, error: null, stale: null }))
      load()
      void refreshStatusRef.current().catch(() => null)
    }
    load()
    // Live mode only: while a backfill is ingesting meetings in the host app, refresh so the dashboard
    // fills in as the brain grows instead of freezing at whatever existed when the window opened.
    // Cheap status poll gates the full re-read for the life of the mount (see STALE_REFRESH_MS below).
    let wasWorking = false
    let wasUnavailable = false
    // Wall-clock floor so now()-derived fields (Going-Cold freshness, days-quiet) don't freeze at
    // whatever they were on first load: even when the meeting count never changes, force a reload
    // once this much time has passed. Comfortably below FRESH_DAYS (14 days) so a tier change is
    // never missed. The poll itself is never self-cleared anymore (see below) so this keeps firing
    // for the life of the mount, not just until the first quiet tick.
    let statusPolling: ReturnType<typeof startSingleFlightStatusPolling<BrainStatusSnapshot | null>> | null = null
    if (window.intelligence) {
      let lastStatusJson: string | null = null
      const statusChanged = (next: BrainStatusSnapshot | null): boolean => {
        let serialized: string
        try {
          serialized = JSON.stringify(next)
        } catch {
          return true
        }
        if (serialized === lastStatusJson) return false
        lastStatusJson = serialized
        return true
      }
      const consumeStatus = (st: BrainStatusSnapshot | null): BrainStatusSnapshot | null => {
        if (cancelled) return st
        if (st?.error) {
          wasUnavailable = true
          if (statusChanged(st)) setStatus(st)
          setState((prev) => {
            const nextError = prev.data ? null : st.error!
            const nextStale = prev.data ? st.error! : null
            if (!prev.loading && prev.error === nextError && prev.stale === nextStale) return prev
            return {
              data: prev.data,
              loading: false,
              error: nextError,
              stale: nextStale
            }
          })
          return st
        }
        if (!st) {
          wasUnavailable = true
          if (statusChanged({ error: INTELLIGENCE_STATUS_UNAVAILABLE_COPY })) {
            setStatus({ error: INTELLIGENCE_STATUS_UNAVAILABLE_COPY })
          }
          return null
        }
        if (statusChanged(st)) setStatus(st)
        if (firstRead) {
          wasWorking ||= brainStatusIsWorking(st)
          return st
        }
        const now = Date.now()
        // A load that failed is tried again while the status answers: nothing else would take the error away.
        if (now - failedAt >= READ_AGAIN_AFTER_FAILURE_MS) wasUnavailable = true
        if (
          shouldReloadForBrainStatus({
            status: st,
            previousRevision: lastRevision,
            wasWorking,
            wasUnavailable,
            lastLoadAt,
            now
          })
        ) {
          load()
        }
        if (typeof st.revision === 'number') lastRevision = st.revision
        wasWorking = brainStatusIsWorking(st)
        wasUnavailable = false
        return st
      }
      statusPolling = startSingleFlightStatusPolling({
        read: () => window.intelligence!.getStatus() as Promise<BrainStatusSnapshot | null>,
        onStatus: consumeStatus,
        onError: () => {
          // An unavailable bridge is unknown, not "still running" forever. The same interval keeps
          // retrying, and explicit callers also surface fixed safe uncertain copy.
          if (!cancelled) {
            wasUnavailable = true
            if (statusChanged({ error: INTELLIGENCE_STATUS_UNAVAILABLE_COPY })) {
              setStatus({ error: INTELLIGENCE_STATUS_UNAVAILABLE_COPY })
            }
          }
        },
        intervalMs: 2_000
      })
      refreshStatusRef.current = statusPolling.refresh
    }
    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        void statusPolling?.refresh().catch(() => null)
      }
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange)
    }
    return () => {
      cancelled = true
      refreshStatusRef.current = async () => null
      reloadRef.current = () => {}
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange)
      }
      statusPolling?.stop()
    }
  }, [])

  return { ...state, status, refreshStatus, reload }
}
