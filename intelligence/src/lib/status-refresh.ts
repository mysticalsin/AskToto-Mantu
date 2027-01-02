export interface BrainStatusSnapshot {
  revision?: number
  backfill?: { running?: boolean }
  live?: { running?: boolean }
  intelligenceIndex?: { running?: boolean; lastError?: string | null }
  error?: string
}

export const BRAIN_STATUS_STALE_REFRESH_MS = 30 * 60 * 1000

export function brainStatusIsWorking(status: BrainStatusSnapshot): boolean {
  return (
    !!status.backfill?.running ||
    !!status.live?.running ||
    !!status.intelligenceIndex?.running
  )
}

/** Coalesce ordinary polls while allowing a caller to require one read newer than the active poll. */
export function createSingleFlightStatusReader<T>(read: () => Promise<T>): {
  poll: () => Promise<T>
  refresh: () => Promise<T>
} {
  let inFlight: Promise<T> | null = null

  const poll = (): Promise<T> => {
    if (inFlight) return inFlight
    const request = read().finally(() => {
      if (inFlight === request) inFlight = null
    })
    inFlight = request
    return request
  }

  const refresh = async (): Promise<T> => {
    const active = inFlight
    if (active) {
      try {
        await active
      } catch {
        // The fresh read below is authoritative even when the earlier poll failed.
      }
    }
    return poll()
  }

  return { poll, refresh }
}

/** Own the hook's one status interval; null values are observations, never a reason to stop polling. */
export function startSingleFlightStatusPolling<T>({
  read,
  onStatus,
  onError,
  intervalMs,
  shouldPoll = () => (typeof document === 'undefined' ? true : document.visibilityState !== 'hidden')
}: {
  read: () => Promise<T>
  onStatus: (status: T) => void
  onError?: (error: unknown) => void
  intervalMs: number
  shouldPoll?: () => boolean
}): {
  refresh: () => Promise<T>
  stop: () => void
} {
  const reader = createSingleFlightStatusReader(async () => {
    try {
      const status = await read()
      onStatus(status)
      return status
    } catch (error) {
      onError?.(error)
      throw error
    }
  })
  const timer = setInterval(() => {
    if (!shouldPoll()) return
    void reader.poll().catch(() => {
      // onError already observed this failure; the same timer owns the retry.
    })
  }, intervalMs)
  return {
    refresh: reader.refresh,
    stop: () => clearInterval(timer)
  }
}

/** How long after a failed load the page asks again, while the status goes on answering. */
export const READ_AGAIN_AFTER_FAILURE_MS = 10_000

/** Full dashboard reads are needed for a persisted change, terminal ingest transition, or clock freshness. */
export function shouldReloadForBrainStatus({
  status,
  previousRevision,
  wasWorking,
  wasUnavailable = false,
  lastLoadAt,
  now
}: {
  status: BrainStatusSnapshot
  previousRevision: number | undefined
  wasWorking: boolean
  wasUnavailable?: boolean
  lastLoadAt: number
  now: number
}): boolean {
  const revisionChanged = typeof status.revision === 'number' && status.revision !== previousRevision
  const settled = wasWorking && !brainStatusIsWorking(status)
  return wasUnavailable || revisionChanged || settled || now - lastLoadAt >= BRAIN_STATUS_STALE_REFRESH_MS
}
