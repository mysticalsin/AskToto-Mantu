import { useEffect, useRef } from 'react'
import type { SaveMeeting } from '@shared/ipc'

/** Shared backoff cap for transcript saves. Auto-save and the leave-path save use this one ceiling. */
export const SAVE_RETRY_MAX_DELAY_MS = 30_000

export type SaveRetryResult =
  | { status: 'saved'; path: string }
  | { status: 'aborted' }
  | { status: 'failed'; error: unknown }

export interface RetrySaveOptions {
  signal: AbortSignal
  maxDelayMs: number
  maxAttempts: number
  save: (body: SaveMeeting) => Promise<{ path: string }>
  onAbortSync?: () => void
  attempt?: number
  /** Wait out the delay for `attempt` before saving. The leave-path saver uses this after its first try. */
  resume?: boolean
}

export interface MeetingSaveRetry {
  signal: () => AbortSignal
  /** Abort the current generation and open a fresh one so the next meeting can save. */
  leaveMeeting: () => void
  /** Abort permanently. Unmount uses this so a late retry cannot write. */
  dispose: () => void
  /** Register a timer that leave and dispose release once, so a backoff cannot fire after the meeting is gone. */
  armTimer: (timer: ReturnType<typeof setTimeout>, release?: () => void) => () => void
}

const retryHolder = globalThis as { meetingSaveRetry?: MeetingSaveRetry }

/**
 * Delay before the next try. `attempt` is the index that just failed (0 → 1s, doubling, capped).
 * A non-positive or non-finite cap waits 0ms so a caller cannot sleep forever on a bad ceiling.
 */
export function retryDelayMs(attempt: number, maxDelayMs: number): number {
  if (!Number.isFinite(maxDelayMs) || maxDelayMs <= 0) return 0
  const step = Number.isFinite(attempt) && attempt > 0 ? Math.floor(attempt) : 0
  return Math.min(1000 * 2 ** step, maxDelayMs)
}

/** Resolves true when the wait was aborted. `onAbortSync` runs inside the abort turn, before the promise settles. */
function waitForRetry(delayMs: number, signal: AbortSignal, onAbortSync?: () => void): Promise<boolean> {
  if (signal.aborted) {
    onAbortSync?.()
    return Promise.resolve(true)
  }
  if (delayMs <= 0) return Promise.resolve(false)
  return new Promise((resolve) => {
    let settled = false
    const finish = (aborted: boolean): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      if (aborted) onAbortSync?.()
      resolve(aborted)
    }
    const onAbort = (): void => finish(true)
    const timer = setTimeout(() => finish(false), delayMs)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Retry `save` until it lands, the attempt cap is spent, or `signal` aborts.
 * A save that already landed is kept even if the signal aborts during that attempt.
 * Aborting during the backoff does not call `save` again.
 */
export async function retrySave(payload: SaveMeeting, options: RetrySaveOptions): Promise<SaveRetryResult> {
  const { signal, maxDelayMs, maxAttempts, save, onAbortSync, resume = false } = options
  let attempt = options.attempt ?? 0
  if (signal.aborted) {
    onAbortSync?.()
    return { status: 'aborted' }
  }
  if (resume) {
    if (await waitForRetry(retryDelayMs(attempt, maxDelayMs), signal, onAbortSync)) return { status: 'aborted' }
    attempt += 1
  }
  for (;;) {
    try {
      const saved = await save(payload)
      return { status: 'saved', path: saved.path }
    } catch (error) {
      if (signal.aborted) {
        onAbortSync?.()
        return { status: 'aborted' }
      }
      if (attempt >= maxAttempts) return { status: 'failed', error }
      if (await waitForRetry(retryDelayMs(attempt, maxDelayMs), signal, onAbortSync)) return { status: 'aborted' }
      attempt += 1
    }
  }
}

export function createMeetingSaveRetry(): MeetingSaveRetry {
  let controller = new AbortController()
  let disposed = false
  const drops = new Set<() => void>()
  const clearTimers = (): void => {
    for (const drop of [...drops]) drop()
  }
  return {
    signal: () => controller.signal,
    leaveMeeting: () => {
      if (disposed) return
      const previous = controller
      controller = new AbortController()
      clearTimers()
      previous.abort()
    },
    dispose: () => {
      if (disposed) return
      disposed = true
      clearTimers()
      controller.abort()
    },
    armTimer: (timer, release) => {
      const clear = (): void => {
        if (release) release()
        else clearTimeout(timer)
      }
      if (disposed) {
        clear()
        return () => undefined
      }
      let dropped = false
      const drop = (): void => {
        if (dropped) return
        dropped = true
        drops.delete(drop)
        clear()
      }
      drops.add(drop)
      return drop
    }
  }
}

export function publishMeetingSaveRetry(retry: MeetingSaveRetry | null): void {
  if (retry) retryHolder.meetingSaveRetry = retry
  else delete retryHolder.meetingSaveRetry
}

/** One gate for the renderer session. Unmount disposes it so a sleeping save cannot outlive the window. */
export function useMeetingSaveRetry(): MeetingSaveRetry {
  const gate = useRef<MeetingSaveRetry | null>(null)
  const api = useRef<MeetingSaveRetry | null>(null)
  if (gate.current === null) gate.current = createMeetingSaveRetry()
  if (api.current === null) {
    api.current = {
      signal: () => gate.current?.signal() ?? AbortSignal.abort(),
      leaveMeeting: () => gate.current?.leaveMeeting(),
      dispose: () => gate.current?.dispose(),
      armTimer: (timer, release) => gate.current?.armTimer(timer, release) ?? release ?? (() => clearTimeout(timer))
    }
  }
  useEffect(() => {
    // Strict-mode remount disposes the first gate. Open a new one so a real session can still retry.
    if (gate.current === null || gate.current.signal().aborted) gate.current = createMeetingSaveRetry()
    if (api.current) publishMeetingSaveRetry(api.current)
    return () => {
      gate.current?.dispose()
      publishMeetingSaveRetry(null)
    }
  }, [])
  const current = api.current
  if (current === null) throw new Error('missing save retry')
  return current
}
