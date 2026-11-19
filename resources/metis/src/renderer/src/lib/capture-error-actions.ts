import { isScreenCapturePermissionError, needsAppRelaunchForScreenCapture } from '@shared/screen-capture'

export type CaptureErrorAction = 'screen' | 'microphone' | 'relaunch'

/** Which recovery buttons a sticky listen error earns. */
export function captureErrorActions(error: string): CaptureErrorAction[] {
  const actions: CaptureErrorAction[] = []
  if (isScreenCapturePermissionError(error)) {
    actions.push(needsAppRelaunchForScreenCapture(error) ? 'relaunch' : 'screen')
  }
  if (/start the microphone|microphone|mic access/i.test(error)) actions.push('microphone')
  return actions
}
