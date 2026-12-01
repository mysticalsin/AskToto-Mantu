/** Permission-dot refresh. One second while Settings is shown, paused while the document is hidden. */

export interface PermissionRefreshEnv {
  window: {
    addEventListener(type: string, listener: () => void): void
    removeEventListener(type: string, listener: () => void): void
  }
  document: {
    visibilityState: string
    addEventListener(type: string, listener: () => void): void
    removeEventListener(type: string, listener: () => void): void
  }
}

export function runPermissionRefresh(
  refresh: () => void,
  env: PermissionRefreshEnv,
  intervalMs: number
): () => void {
  let interval: ReturnType<typeof setInterval> | null = null
  const hidden = (): boolean => env.document.visibilityState === 'hidden'
  const disarm = (): void => {
    if (!interval) return
    clearInterval(interval)
    interval = null
  }
  const arm = (): void => {
    disarm()
    if (hidden()) return
    interval = setInterval(refresh, intervalMs)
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
  env.window.addEventListener('focus', onFocus)
  env.document.addEventListener('visibilitychange', onVisibility)
  refresh()
  if (!hidden()) arm()
  return () => {
    disarm()
    env.window.removeEventListener('focus', onFocus)
    env.document.removeEventListener('visibilitychange', onVisibility)
  }
}
