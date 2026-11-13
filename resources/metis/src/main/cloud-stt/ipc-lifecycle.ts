import {
  type CloudSttLiveHandlers,
  type CloudSttLiveStartOpts,
  type CloudSttLiveStopResult,
  startCloudSttLive,
  stopCloudSttLive
} from './live-session'
import { cloudSttRequestBelongsToOwner, replaceCloudSttSessionIfCurrent } from './session-replacement'

type StartResult = Awaited<ReturnType<typeof startCloudSttLive>>

const SESSION_ENDED_ERROR = 'Cloud speech session ended before it finished starting.'

export type CloudSttIpcOwnerShape = { webContentsId: number; captureId?: string }

export type CloudSttIpcLifecycleDeps<Owner extends CloudSttIpcOwnerShape> = {
  getOwner: () => Owner | null
  setOwner: (owner: Owner | null) => void
  startLive?: typeof startCloudSttLive
  stopLive?: typeof stopCloudSttLive
}

/**
 * Main-process IPC ownership of the single live cloud-STT session. The start/stop IPC handlers
 * delegate here so the owner/stop/start ordering is testable without Electron.
 */
export function createCloudSttIpcLifecycle<Owner extends CloudSttIpcOwnerShape>(deps: CloudSttIpcLifecycleDeps<Owner>) {
  const startLive = deps.startLive ?? startCloudSttLive
  const stopLive = deps.stopLive ?? stopCloudSttLive
  // The graceful stop currently flushing the owner's tail. It is bounded by the stop timeout, and the
  // owner stays current until it settles so the flush finals still reach their renderer.
  let flushing: Promise<unknown> | null = null
  const currentFlush = (): Promise<unknown> | null => flushing
  let generation = 0
  type Wait = { owner: Owner; cancelled: boolean; signal: Promise<void>; cancel: () => void }
  const waiting = new Set<Wait>()
  const newWait = (owner: Owner): Wait => {
    let release!: () => void
    const signal = new Promise<void>((resolve) => {
      release = resolve
    })
    const wait: Wait = {
      owner,
      cancelled: false,
      signal,
      cancel: () => {
        wait.cancelled = true
        release()
      }
    }
    return wait
  }
  return {
    async start(input: {
      createOwner: () => Owner
      isCurrent: (owner: Owner) => boolean
      liveOpts: () => CloudSttLiveStartOpts
      handlers: (isCurrent: () => boolean) => Omit<CloudSttLiveHandlers, 'onStatus'>
      stale: () => StartResult
    }): Promise<StartResult> {
      const owner = input.createOwner()
      const mine = ++generation
      if (flushing) {
        // A start that arrives mid-flush must not take ownership (that would drop the old session's
        // finals) nor close the old session (that would report the flush as timed out). While it waits
        // it owns nothing, so it can be cancelled by its own stop or voided by a newer start, a force
        // stop or an invalidation; each bumps the generation.
        const wait = newWait(owner)
        waiting.add(wait)
        try {
          for (let flush = currentFlush(); flush && !wait.cancelled; flush = currentFlush()) {
            await Promise.race([flush.catch(() => {}), wait.signal])
          }
        } finally {
          waiting.delete(wait)
        }
        if (wait.cancelled || generation !== mine) return input.stale()
      }
      deps.setOwner(owner)
      const isCurrent = (): boolean => input.isCurrent(owner)
      let opened = false
      let ended = false
      // A fresh start is an explicit replacement, not a graceful end of the prior capture.
      const result = await replaceCloudSttSessionIfCurrent<StartResult>({
        stop: () => stopLive(),
        isCurrent,
        stale: () => (ended ? { ok: false, error: SESSION_ENDED_ERROR, code: 'CLOSED' } : input.stale()),
        start: () =>
          startLive(input.liveOpts(), {
            ...input.handlers(isCurrent),
            // A session that ends on its own (queue overflow, provider close) must not leave a stale
            // owner behind. Only this session's owner is cleared, and only after it opened: a failed
            // start is reported by the result below.
            onStatus: (status) => {
              if (status === 'open') opened = true
              if (status !== 'closed' || !opened) return
              ended = true
              if (deps.getOwner() === owner) deps.setOwner(null)
            }
          })
      })
      if (!result.ok && deps.getOwner() === owner) deps.setOwner(null)
      return result
    },

    /** A stop for a start that is still waiting for the previous flush cancels that start. */
    cancelWaitingStart(webContentsId: number, requestedCaptureId: unknown): boolean {
      let cancelled = false
      for (const wait of waiting) {
        if (wait.owner.webContentsId !== webContentsId) continue
        if (!cloudSttRequestBelongsToOwner(wait.owner.captureId, requestedCaptureId)) continue
        wait.cancel()
        cancelled = true
      }
      return cancelled
    },

    /** A renderer replacement or sign-out voids every waiting start and hard-closes the session. */
    invalidate(): void {
      generation += 1
      deps.setOwner(null)
      void stopLive()
    },

    async stop(owner: Owner, force: boolean): Promise<CloudSttLiveStopResult> {
      if (force) generation += 1
      const stopping = (async () => {
        const result = await stopLive({ graceful: !force, timeoutMs: 5_000 })
        if (deps.getOwner() === owner) deps.setOwner(null)
        return result
      })()
      if (!force) {
        flushing = stopping
        const clear = (): void => {
          if (flushing === stopping) flushing = null
        }
        stopping.then(clear, clear)
      }
      return stopping
    }
  }
}
