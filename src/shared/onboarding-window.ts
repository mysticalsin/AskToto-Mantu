/**
 * Shared contract for toggling the onboarding stage between full-screen and windowed mode.
 */
export const ONBOARDING_WINDOW_TOGGLE_IPC = 'window:toggleOnboardingWindowed'
export const ONBOARDING_WINDOW_STATE_IPC = 'window:getOnboardingWindowed'

export interface OnboardingWindowState {
  windowed: boolean
}

export interface OnboardingRect {
  x: number
  y: number
  width: number
  height: number
}

export const ONBOARDING_WINDOWED_MIN_WIDTH = 760
export const ONBOARDING_WINDOWED_MIN_HEIGHT = 560

/**
 * Centered desktop-friendly onboarding window inside the display workArea (leaving menu bar,
 * Dock, and taskbar clear so users can drag, resize, and multitask during setup).
 */
export function onboardingWindowedBounds(workArea: OnboardingRect): OnboardingRect {
  const width = Math.min(workArea.width, Math.max(960, Math.round(workArea.width * 0.8)))
  const height = Math.min(workArea.height, Math.max(640, Math.round(workArea.height * 0.84)))
  return {
    x: workArea.x + Math.round((workArea.width - width) / 2),
    y: workArea.y + Math.round((workArea.height - height) / 2),
    width,
    height
  }
}
