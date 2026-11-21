/**
 * Explicit lifecycle for the overlay window.
 * The page's document.hidden flag is not enough: a window can be isVisible and still
 * sit on another Space, or be the 8x2 hidden rest. Content protection stays on;
 * harnesses read the probe instead of a screenshot.
 */

export const VISIBILITY_DEADLINE_MS = 2_000
export const QUIT_BUDGET_MS = 3_000
export const STAY_VISIBLE_CLICKS = 5
export const WINDOW_USER_VISIBLE_CHANNEL = 'window:user-visible'
export const INFRASTRUCTURE_TIMEOUT_RETRIES = 1

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface Observation {
  hasWindow: boolean
  isVisible: boolean
  opacity: number
  bounds: Rect
  activeDisplay: Rect
  onCurrentSpace: boolean
  contentProtected: boolean
  intentionalHairline: boolean
}

export interface VisibilityProbe {
  userVisible: boolean
  isVisible: boolean
  onCurrentSpace: boolean
  opacity: number
  bounds: Rect
  activeDisplay: Rect
  contentProtected: boolean
  screenshotReliable: boolean
  pinnedToAllSpaces: boolean
}

export type LifecyclePhase =
  | 'absent'
  | 'off-space'
  | 'activating'
  | 'user-visible'
  | 'intentionally-hidden'
  | 'quitting'

export interface LifecycleState {
  phase: LifecyclePhase
  settingsOpen: boolean
  clicksWhileVisible: number
  claimAt: number | null
  quitAt: number | null
  pinned: boolean
}

export const initialLifecycle: LifecycleState = {
  phase: 'absent',
  settingsOpen: false,
  clicksWhileVisible: 0,
  claimAt: null,
  quitAt: null,
  pinned: false
}

export type LifecycleCommand =
  | { type: 'pin-all-spaces' }
  | { type: 'place'; bounds: Rect }
  | { type: 'publish'; userVisible: boolean }
  | { type: 'keep-content-protection' }
  | { type: 'keep-settings' }
  | { type: 'close-settings' }
  | { type: 'force-quit' }
  | { type: 'hide' }

export type LifecycleEvent =
  | { type: 'boot' | 'activate'; at: number; observation: Observation }
  | { type: 'observe'; at: number; observation: Observation }
  | { type: 'click'; at: number }
  | { type: 'settings'; open: boolean }
  | { type: 'bar-collapse'; cause: 'user' | 'automatic' }
  | { type: 'quit'; at: number }
  | { type: 'quit-finished'; at: number }
  | { type: 'tick'; at: number }

export interface LifecycleStep {
  state: LifecycleState
  commands: LifecycleCommand[]
}

export function overlapArea(a: Rect, b: Rect): number {
  const width = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x))
  const height = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))
  return width * height
}

export function isHairline(bounds: Rect): boolean {
  return bounds.width <= 8 && bounds.height <= 2
}

/** True only when the person can actually see the window on the current Space. */
export function isUserVisible(observation: Observation): boolean {
  if (!observation.isVisible) return false
  if (!(observation.opacity > 0)) return false
  if (!observation.onCurrentSpace) return false
  if (isHairline(observation.bounds)) return false
  return overlapArea(observation.bounds, observation.activeDisplay) > 0
}

export function claimLandedInTime(claimAt: number, landedAt: number): boolean {
  return landedAt >= claimAt && landedAt - claimAt <= VISIBILITY_DEADLINE_MS
}

export function quitFinishedOnTime(quitAt: number, finishedAt: number): boolean {
  return finishedAt >= quitAt && finishedAt - quitAt <= QUIT_BUDGET_MS
}

/** Interface sounds, including onboarding music, play only while the window is user-visible. */
export function uiSoundsAllowed(userVisible: boolean, uiSoundsEnabled: boolean): boolean {
  return userVisible && uiSoundsEnabled
}

/**
 * An automatic bar collapse must not dismiss Settings. An explicit minimize still may.
 * Returning false means the collapse itself is refused while Settings is open.
 */
export function collapseMayProceed(settingsOpen: boolean, cause: 'user' | 'automatic'): boolean {
  if (settingsOpen && cause === 'automatic') return false
  return true
}

export function placeOnActiveDisplay(bounds: Rect, display: Rect, hairline: boolean): Rect | null {
  if (hairline) return null
  if (overlapArea(bounds, display) > 0) return null
  const width = Math.min(Math.max(bounds.width, 1), display.width)
  const height = Math.min(Math.max(bounds.height, 1), display.height)
  const x = Math.min(Math.max(bounds.x, display.x), display.x + display.width - width)
  const y = Math.min(Math.max(bounds.y, display.y), display.y + display.height - height)
  return { x, y, width, height }
}

export function visibilityProbe(observation: Observation, pinnedToAllSpaces: boolean): VisibilityProbe {
  return {
    userVisible: isUserVisible(observation),
    isVisible: observation.isVisible,
    onCurrentSpace: observation.onCurrentSpace,
    opacity: observation.opacity,
    bounds: observation.bounds,
    activeDisplay: observation.activeDisplay,
    contentProtected: observation.contentProtected,
    screenshotReliable: !observation.contentProtected,
    pinnedToAllSpaces
  }
}

export function classifyTestFailure(
  error: unknown,
  attempt: number
): 'retry' | 'infrastructure-timeout' | 'assertion' {
  const message = error instanceof Error ? error.message : String(error)
  const timeout = /timed out|timeout/i.test(message)
  if (!timeout) return 'assertion'
  return attempt >= INFRASTRUCTURE_TIMEOUT_RETRIES ? 'infrastructure-timeout' : 'retry'
}

function same(state: LifecycleState, commands: LifecycleCommand[] = []): LifecycleStep {
  return { state, commands }
}

function claim(state: LifecycleState, at: number, observation: Observation): LifecycleStep {
  const hairline = observation.intentionalHairline || isHairline(observation.bounds)
  const commands: LifecycleCommand[] = [{ type: 'keep-content-protection' }, { type: 'pin-all-spaces' }]
  const placed = placeOnActiveDisplay(observation.bounds, observation.activeDisplay, hairline)
  if (placed) commands.push({ type: 'place', bounds: placed })
  const predicted: Observation = {
    ...observation,
    bounds: placed ?? observation.bounds,
    onCurrentSpace: true,
    isVisible: observation.isVisible || !hairline
  }
  const userVisible = !hairline && isUserVisible(predicted)
  commands.push({ type: 'publish', userVisible })
  return {
    state: {
      ...state,
      phase: userVisible ? 'user-visible' : 'intentionally-hidden',
      pinned: true,
      claimAt: at,
      clicksWhileVisible: userVisible ? 0 : state.clicksWhileVisible
    },
    commands
  }
}

export function reduceLifecycle(state: LifecycleState, event: LifecycleEvent): LifecycleStep {
  switch (event.type) {
    case 'boot':
    case 'activate':
      return claim(state, event.at, event.observation)
    case 'observe': {
      if (state.phase === 'absent' || state.phase === 'off-space') {
        const phase = isUserVisible(event.observation)
          ? 'user-visible'
          : event.observation.intentionalHairline
            ? 'intentionally-hidden'
            : 'off-space'
        return same({ ...state, phase })
      }
      if (isUserVisible(event.observation)) {
        return same({ ...state, phase: 'user-visible' }, [{ type: 'publish', userVisible: true }])
      }
      return same(state)
    }
    case 'click': {
      if (state.phase !== 'user-visible') return same(state)
      return same({ ...state, clicksWhileVisible: state.clicksWhileVisible + 1 })
    }
    case 'settings':
      return same({ ...state, settingsOpen: event.open })
    case 'bar-collapse': {
      if (!collapseMayProceed(state.settingsOpen, event.cause)) {
        return same(state, [{ type: 'keep-settings' }])
      }
      if (event.cause === 'user' && state.settingsOpen) {
        return same({ ...state, settingsOpen: false }, [{ type: 'close-settings' }])
      }
      return same(state)
    }
    case 'quit':
      return same({ ...state, phase: 'quitting', quitAt: event.at })
    case 'tick': {
      if (state.phase !== 'quitting' || state.quitAt === null) return same(state)
      if (event.at - state.quitAt >= QUIT_BUDGET_MS) return same(state, [{ type: 'force-quit' }])
      return same(state)
    }
    case 'quit-finished': {
      const late = state.quitAt !== null && !quitFinishedOnTime(state.quitAt, event.at)
      return same({ ...state, phase: 'absent' }, late ? [{ type: 'force-quit' }] : [])
    }
    default:
      return same(state)
  }
}
