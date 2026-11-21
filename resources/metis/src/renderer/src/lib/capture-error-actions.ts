import { isScreenCapturePermissionError, needsAppRelaunchForScreenCapture } from '@shared/screen-capture'

export type CaptureErrorAction = 'screen' | 'microphone' | 'relaunch'

/** Which recovery buttons a sticky listen error earns. */
export function captureErrorActions(error: string): CaptureErrorAction[] {
  const actions: CaptureErrorAction[] = []
  if (isScreenCapturePermissionError(error)) {
    actions.push(needsAppRelaunchForScreenCapture(error) ? 'relaunch' : 'screen')
  }
  // Only a failure to start the mic: a system audio note may still mention "your microphone" as the fallback.
  if (/^Couldn't start the microphone|^Could not start the microphone|mic access/i.test(error))
    actions.push('microphone')
  return actions
}
