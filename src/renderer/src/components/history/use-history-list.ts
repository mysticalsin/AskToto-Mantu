/**
 * What History lists: the rows, the search behind them and the phase of the request.
 *
 * Invariants:
 *   - Without a query the newest rows are asked for first (HISTORY_FIRST_PAGE), then the full list. Until a
 *     complete answer arrives the rows are `partial`: nothing may count them or call the list empty.
 *   - A first page never replaces a complete answer, and an older request never replaces a newer one. With the
 *     whole list on screen no first page is asked for: it would cut the list to its top until the next one is in.
 *   - A row deleted or renamed while a list is still out stays so when that list arrives.
 */
import { type MutableRefObject, useCallback, useEffect, useRef, useState } from 'react'
import { beginHistoryRequest, type HistoryRequest } from '../../lib/history-trace'
import { fetchHistory, fetchNewestMeetings, type HistoryItem } from './list-fetch'
import { armSlowNotice, nextListPhase, type ListPhase } from './list-status'

/** Debounce before firing a typed search: coalesces rapid typing while leaving headroom for the 300ms target. */
export const SEARCH_DEBOUNCE_MS = 100

/** A first page, the whole list, or the hits of a search. */
type Shown = 'page' | 'list' | 'hits'

export function useHistoryList(q: string, qRef: MutableRefObject<string>) {
  // Monotonic id shared by every recallList/recallSearch fetch (the debounced search effect below AND
  // refreshList's post-import refresh): whichever request was issued LAST wins when it resolves, so a
  // slow earlier response (or an import's refresh landing well after the user kept typing/searching) can
  // never clobber a fresher result already on screen.
  const fetchSeqRef = useRef(0)
  /** The newest of those requests that was answered. A later one that fails, or is still out, is no answer. */
  const answeredSeqRef = useRef(0)
  // The traced list request whose response is waiting to be painted.
  const unpaintedRequestRef = useRef<HistoryRequest | null>(null)
  // The value actually sent to the IPC search and used for grouping. It updates SEARCH_DEBOUNCE_MS after `q`
  // settles (same delay the search IPC call waits for below), so every keystroke's re-render groups against
  // this stable value instead of re-running groupByLocalDate synchronously on each keystroke.
  const [debouncedQ, setDebouncedQ] = useState('')
  const [items, setItems] = useState<HistoryItem[]>([])
  /** How many meetings the current search matched in all (main returns at most the top few). */
  const [matchTotal, setMatchTotal] = useState(0)
  /** The list request's phase (list-status.ts): bounded loading, slow, failed or answered. */
  const [phase, setPhase] = useState<ListPhase>('loading')
  /** Bumped by the degraded banner's Retry to re-run the fetch effect below for the same query. */
  const [reloadKey, setReloadKey] = useState(0)
  /** The rows on screen are a first page. */
  const [partial, setPartial] = useState(false)
  /** What the rows on screen are, read by requests and answers that come between renders. */
  const onScreenRef = useRef<Shown | null>(null)
  // Deletes (null) and renames made while a list was out: main may have read those files before the change.
  const pendingRef = useRef(0)
  const editsRef = useRef(new Map<string, string | null>())

  const show = useCallback((rows: HistoryItem[], total: number, what: Shown): void => {
    const edits = editsRef.current
    setItems(
      edits.size === 0
        ? rows
        : rows.flatMap((row) => {
            const title = edits.get(row.file)
            if (title === null) return []
            return title === undefined ? [row] : [{ ...row, title }]
          })
    )
    setMatchTotal(total)
    onScreenRef.current = what
    setPartial(what === 'page')
  }, [])

  const rowsRef = useRef(0)

  const request = useCallback((query: string, trace?: HistoryRequest['trace']) => {
    pendingRef.current += 1
    return fetchHistory(query, trace)
  }, [])
  // Called after the answer was shown (or dropped), so it was patched with the edits first.
  const settle = useCallback((): void => {
    pendingRef.current -= 1
    if (pendingRef.current === 0) editsRef.current.clear()
  }, [])

  const edit = useCallback((file: string, title: string | null): void => {
    if (pendingRef.current > 0) editsRef.current.set(file, title)
    setItems((xs) =>
      title === null ? xs.filter((x) => x.file !== file) : xs.map((x) => (x.file === file ? { ...x, title } : x))
    )
  }, [])

  // Re-runs the same list/search fetch the mount effect below uses, so a freshly imported meeting shows
  // up immediately, as how onTrash/commitEdit update `items` after their own mutation. Reads the
  // LIVE query via qRef (not a closed-over `q`) and shares fetchSeqRef's ordering guard with the debounced
  // search effect below, so an import that finishes well after the user changed/kept typing a search can
  // neither search on a stale click-time query nor clobber a fresher, already-displayed result.
  const refreshList = useCallback((): void => {
    const typed = qRef.current
    const query = typed.trim()
    const seq = ++fetchSeqRef.current
    request(query)
      .then((l) => {
        if (seq !== fetchSeqRef.current) return
        answeredSeqRef.current = seq
        show(l.items, l.total, query ? 'hits' : 'list')
        // It stands in for a search it stopped, which no longer says what these rows answer.
        setDebouncedQ(typed)
        // This answer superseded whatever request was still out, so it also ends that request's spinner.
        setPhase((current) => nextListPhase(current, 'answered'))
      })
      .catch(() => {
        if (seq !== fetchSeqRef.current) return
        // This request stopped the search before it, so nothing else will report that the search failed. A
        // list that fails here keeps its rows. With none, an answered "no meetings" no longer holds, while a
        // full list still out reports for itself.
        if (query) setPhase((current) => nextListPhase(current, 'failed'))
        else if (rowsRef.current === 0)
          setPhase((current) => (current === 'ready' ? nextListPhase(current, 'failed') : current))
      })
      .finally(settle)
  }, [qRef, request, settle, show])

  // Single fetch owner: immediate on mount / empty query, debounced for typed searches.
  // A stale-guard drops out-of-order resolutions so a slow earlier response can't overwrite a newer one.
  useEffect(() => {
    let stale = false
    let cancelSlow = (): void => {}
    const run = async (): Promise<void> => {
      setPhase((current) => nextListPhase(current, 'request'))
      // A source that has not answered within HISTORY_DEGRADED_MS turns the spinner into the degraded
      // banner, keeping the rows already shown; the answer, whenever it lands, still replaces them.
      cancelSlow = armSlowNotice(() => {
        if (!stale) setPhase((current) => nextListPhase(current, 'slow'))
      })
      const seq = ++fetchSeqRef.current
      const query = q.trim()
      // fetchSeqRef guards against refreshList's post-import fetch (or another run of this same effect)
      // resolving out of order; `stale` additionally covers this effect's own cleanup (q changed again
      // before this particular run resolved).
      const latest = (): boolean => !stale && seq === fetchSeqRef.current
      const painting = (traced: HistoryRequest | null): void => {
        if (!traced) return
        unpaintedRequestRef.current?.discarded()
        unpaintedRequestRef.current = traced
      }
      // Both traces count from here: time to the first rows, and time to the full list.
      const since = performance.now()
      if (!query && onScreenRef.current !== 'list') {
        const first = beginHistoryRequest(undefined, since)
        pendingRef.current += 1
        try {
          const rows = await fetchNewestMeetings(first.trace)
          first.resolved()
          // An empty first page says nothing: the full list decides what there is.
          if (latest() && rows.length > 0) {
            show(rows, rows.length, 'page')
            setDebouncedQ(q)
            painting(first)
          } else first.discarded()
        } catch {
          // The full list below is the request that reports a failure.
          first.failed()
        } finally {
          settle()
        }
        if (stale) return
      }
      const traced = query ? null : beginHistoryRequest(undefined, since)
      // Main stops a search when a newer one is sent: what the stopped one resolves with is no answer.
      const stopped = (): boolean => query !== '' && seq !== fetchSeqRef.current
      request(query, traced?.trace)
        .then((l) => {
          traced?.resolved()
          const answer = !stale && !stopped()
          // A list refresh that was sent later wins only once it has answered: it can fail. Over a first page
          // any complete list is better.
          if (answer && (seq > answeredSeqRef.current || onScreenRef.current === 'page')) {
            answeredSeqRef.current = Math.max(answeredSeqRef.current, seq)
            show(l.items, l.total, query ? 'hits' : 'list')
            setDebouncedQ(q)
            painting(traced)
          } else traced?.discarded()
          if (answer) setPhase((current) => nextListPhase(current, 'answered'))
        })
        .catch(() => {
          traced?.failed()
          // A failure superseded by refreshList's newer answer is not a failed list.
          if (!stale)
            setPhase((current) => nextListPhase(current, seq > answeredSeqRef.current ? 'failed' : 'answered'))
        })
        .finally(() => {
          settle()
          // A stopped search leaves its slow notice to cover the request that replaced it.
          if (!stopped()) cancelSlow()
        })
    }
    if (!q.trim()) {
      void run()
      return () => {
        stale = true
        cancelSlow()
      }
    }
    const t = setTimeout(run, SEARCH_DEBOUNCE_MS)
    return () => {
      stale = true
      clearTimeout(t)
      cancelSlow()
    }
  }, [q, reloadKey, request, settle, show])

  const retryList = useCallback((): void => setReloadKey((key) => key + 1), [])

  useEffect(() => {
    rowsRef.current = items.length
    unpaintedRequestRef.current?.painted()
    unpaintedRequestRef.current = null
  }, [items])

  useEffect(() => () => unpaintedRequestRef.current?.discarded(), [])

  return { items, matchTotal, phase, debouncedQ, partial, edit, refreshList, retryList }
}
