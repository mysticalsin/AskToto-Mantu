export interface SpeechPackPoll {
  /** Re-checks whether there is anything to watch and arms the timer if so. Cheap, safe to call often. */
  wake(): void
  stop(): void
}

/**
 * One owned authorization refresh poll that runs only while there is something to watch (`isBusy`: a speech
 * engine exists or an install, repair or backup is in flight). It disarms itself after the first tick that finds
 * nothing left, and `wake()` re-arms it when work starts. Teardown stops it before the pack service shuts down.
 */
export function startSpeechPackPoll(refresh: () => void, isBusy: () => boolean, intervalMs = 1000): SpeechPackPoll {
  let timer: ReturnType<typeof setInterval> | null = null
  let stopped = false
  const disarm = (): void => {
    if (timer) clearInterval(timer)
    timer = null
  }
  const tick = (): void => {
    refresh()
    if (!isBusy()) disarm()
  }
  const wake = (): void => {
    if (stopped || timer || !isBusy()) return
    timer = setInterval(tick, intervalMs)
    timer.unref()
  }
  wake()
  return {
    wake,
    stop: () => {
      stopped = true
      disarm()
    }
  }
}

export function waitForSpeechPackQuitFlush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 2000))
}
