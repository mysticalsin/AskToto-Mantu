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
 * Main-process IPC ownership of the single live cloud-speech session. Start waits out a graceful
 * flush before it takes the owner, so the previous capture's finals still reach their renderer.
 */
export function createCloudSttIpcLifecycle<Owner extends CloudSttIpcOwnerShape>(deps: CloudSttIpcLifecycleDeps<Owner>) {
  const startLive = deps.startLive ?? startCloudSttLive
  const stopLive = deps.stopLive ?? stopCloudSttLive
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
        const wait = newWait(owner)
        waiting.add(wait)
        try {
          for (let flush = currentFlush(); flush && !wait.cancelled; flush = currentFlush()) {
            await Promise.race([flush.catch(() => undefined), wait.signal])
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
      const result = await replaceCloudSttSessionIfCurrent<StartResult>({
        stop: () => stopLive(),
        isCurrent,
        stale: () => (ended ? { ok: false, error: SESSION_ENDED_ERROR, code: 'CLOSED' } : input.stale()),
        start: () =>
          startLive(input.liveOpts(), {
            ...input.handlers(isCurrent),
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

    /** A stop for a start that is still waiting on the previous flush cancels that start. */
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
