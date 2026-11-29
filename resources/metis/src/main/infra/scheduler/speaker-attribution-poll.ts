/**
 * One timer for the meeting-window reader.
 * Features call this. This file does not import a feature (infra must not).
 * The next delay is read after each tick so the caller can back off.
 */

export function startSpeakerAttributionPoll(
  tick: () => void | Promise<void>,
  everyMs: number | (() => number)
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  const delayMs = (): number => {
    try {
      const raw = typeof everyMs === 'function' ? everyMs() : everyMs
      if (!Number.isFinite(raw) || raw < 1) return 1_000
      return raw
    } catch {
      return 1_000
    }
  }
  const arm = (): void => {
    if (stopped) return
    timer = setTimeout(fire, delayMs())
  }
  const fire = (): void => {
    timer = undefined
    if (stopped) return
    let result: void | Promise<void>
    try {
      result = tick()
    } catch {
      arm()
      return
    }
    if (result && typeof (result as Promise<void>).then === 'function') {
      void (result as Promise<void>).then(
        () => arm(),
        () => arm()
      )
      return
    }
    arm()
  }
  arm()
  return () => {
    stopped = true
    if (timer) clearTimeout(timer)
    timer = undefined
  }
}
