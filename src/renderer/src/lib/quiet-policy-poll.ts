/** Quiet-policy refresh. Fifteen seconds while the overlay is shown, paused while it is hidden. */

export const QUIET_POLICY_POLL_MS = 15_000

interface QuietEventTarget {
  addEventListener?(type: string, listener: () => void): void
  removeEventListener?(type: string, listener: () => void): void
}

export interface QuietPolicyPollEnv {
  window: QuietEventTarget
  document?: QuietEventTarget & { visibilityState: string }
  subscribeSettings(listener: () => void): () => void
  /**
   * Meeting phase changed. The call flag is the second writer of the policy the overlay shows.
   * A bridge without it (the update-restart stub) leaves the 15s read as the backstop.
   */
  subscribeMeeting?(listener: () => void): () => void
}

function listen(target: QuietEventTarget | undefined, type: string, listener: () => void): void {
  if (typeof target?.addEventListener === 'function') target.addEventListener(type, listener)
}

function unlisten(target: QuietEventTarget | undefined, type: string, listener: () => void): void {
  if (typeof target?.removeEventListener === 'function') target.removeEventListener(type, listener)
}

export function startQuietPolicyPoll(refresh: () => void, env: QuietPolicyPollEnv): () => void {
  let interval: ReturnType<typeof setInterval> | null = null
  const page = env.document
  const hidden = (): boolean => page?.visibilityState === 'hidden'
  const disarm = (): void => {
    if (!interval) return
    clearInterval(interval)
    interval = null
  }
  const arm = (): void => {
    disarm()
    if (hidden()) return
    interval = setInterval(refresh, QUIET_POLICY_POLL_MS)
  }
  const onFocus = (): void => {
    if (!hidden()) refresh()
  }
  const onVisibility = (): void => {
    if (hidden()) {
      disarm()
      return
    }
    refresh()
    arm()
  }
  const unsubscribe = env.subscribeSettings(refresh)
  const unsubscribeMeeting = env.subscribeMeeting?.(refresh) ?? (() => {})
  listen(env.window, 'focus', onFocus)
  listen(page, 'visibilitychange', onVisibility)
  refresh()
  arm()
  return () => {
    disarm()
    unlisten(env.window, 'focus', onFocus)
    unlisten(page, 'visibilitychange', onVisibility)
    unsubscribe()
    unsubscribeMeeting()
  }
}
