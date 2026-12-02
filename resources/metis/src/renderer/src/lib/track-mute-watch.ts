/**
 * Grace-period watcher for a capture track going `muted`. A short mute is routine (the OS pauses a source
 * for a moment on a device switch), so nothing happens straight away. If the track is still muted after the
 * grace period, `onStillMuted` fires once so the caller can re-acquire the source. Returns a disposer.
 */
export const MUTE_GRACE_MS = 800

export function watchTrackMute(
  track: MediaStreamTrack,
  onStillMuted: () => void,
  graceMs: number = MUTE_GRACE_MS
): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  const clear = (): void => {
    if (timer) clearTimeout(timer)
    timer = null
  }
  track.onmute = (): void => {
    clear()
    timer = setTimeout(() => {
      timer = null
      if (track.muted) onStillMuted()
    }, graceMs)
  }
  track.onunmute = clear
  return () => {
    clear()
    track.onmute = null
    track.onunmute = null
  }
}
