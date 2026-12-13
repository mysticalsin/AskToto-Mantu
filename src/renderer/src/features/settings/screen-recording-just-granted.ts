import type { PlatformPermissions } from '@shared/ipc'

/**
 * True on the rising edge when screen recording flips to 'granted' after already being observed as
 * another value. A running macOS process needs a relaunch for ScreenCaptureKit to see the grant.
 */
export function screenRecordingJustGranted(
  prev: PlatformPermissions['screenRecording'] | null,
  current: PlatformPermissions['screenRecording'],
  isWin: boolean
): boolean {
  return !isWin && prev !== null && prev !== 'granted' && current === 'granted'
}
