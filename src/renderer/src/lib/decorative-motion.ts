/**
 * Gate for decorative motion that keeps the GPU process awake while the overlay is idle.
 *
 * The stealth rim's opacity breathe asks the compositor for frames even when nobody is using the
 * window. Hidden, unfocused, or no real input for DECORATIVE_IDLE_MS pauses that chrome. Pointer
 * movement does not count: an always-on-top bar sits under the cursor and was keeping the GPU helper awake.
 *
 * Orbs are not decorative and do not read this gate. In round-7 QA it froze the resting Circle and the
 * idle Jarvis cloud within 500 ms of the last click ("the orbs don't seem to have the animations").
 * Orb cadence lives in decorative-frame-loop.ts and orb pausing in orb-motion.ts.
 */

/** Focused and quiet. Short on purpose: Gauge still measured ~2.2% GPU helper while "quiet". */
export const DECORATIVE_IDLE_MS = 500
export const DECOR_PAUSED_CLASS = 'metis-decor-paused'

export function decorativeMotionPaused(input: {
  hidden: boolean
  /** False when the overlay window is blurred. Omitted means "do not treat focus as a signal". */
  focused?: boolean
  idleForMs: number
  idleLimitMs?: number
}): boolean {
  if (input.hidden) return true
  if (input.focused === false) return true
  return input.idleForMs >= (input.idleLimitMs ?? DECORATIVE_IDLE_MS)
}

/** Whether a decorative loop may schedule another frame. Non-decorative states ignore the gate. */
export function decorativeLoopRuns(input: { paused: boolean; decorative: boolean }): boolean {
  if (!input.decorative) return true
  return !input.paused
}

type Listener = (paused: boolean) => void

let paused = false
const listeners = new Set<Listener>()

export function isDecorativeMotionPaused(): boolean {
  return paused
}

export function subscribeDecorativeMotion(listener: Listener): () => void {
  listeners.add(listener)
  listener(paused)
  return () => {
    listeners.delete(listener)
  }
}

function publish(next: boolean): void {
  if (next === paused) return
  paused = next
  for (const listener of listeners) listener(paused)
}

export function applyDecorativeMotionClass(
  root: { classList: { toggle: (name: string, on: boolean) => void } },
  pausedNow: boolean
): void {
  root.classList.toggle(DECOR_PAUSED_CLASS, pausedNow)
}

export interface DecorativeMotionEnv {
  document: {
    visibilityState: string
    hasFocus?: () => boolean
    documentElement: { classList: { toggle: (name: string, on: boolean) => void } }
    addEventListener: (type: string, listener: () => void, options?: boolean | AddEventListenerOptions) => void
    removeEventListener: (type: string, listener: () => void, options?: boolean | AddEventListenerOptions) => void
  }
  window: {
    addEventListener: (type: string, listener: () => void, options?: boolean | AddEventListenerOptions) => void
    removeEventListener: (type: string, listener: () => void, options?: boolean | AddEventListenerOptions) => void
  }
  now?: () => number
  idleMs?: number
  setTimer?: (callback: () => void, ms: number) => unknown
  clearTimer?: (handle: unknown) => void
}

/** Hidden, unfocused, or no click/key/wheel for `idleMs`, pauses decorative loops. Returns a disposer. */
export function installDecorativeMotionGate(env: DecorativeMotionEnv): () => void {
  const now = env.now ?? (() => performance.now())
  const idleMs = env.idleMs ?? DECORATIVE_IDLE_MS
  const setTimer = env.setTimer ?? ((callback, ms) => setTimeout(callback, ms))
  const clearTimer = env.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>))
  let lastInput = now()
  let focused = env.document.hasFocus?.() ?? true
  let timer: unknown = null

  const sync = (): void => {
    const hidden = env.document.visibilityState === 'hidden'
    const next = decorativeMotionPaused({
      hidden,
      focused,
      idleForMs: now() - lastInput,
      idleLimitMs: idleMs
    })
    applyDecorativeMotionClass(env.document.documentElement, next)
    publish(next)
  }
  const arm = (): void => {
    if (timer !== null) clearTimer(timer)
    timer = setTimer(sync, idleMs)
  }
  const onInput = (): void => {
    lastInput = now()
    sync()
    arm()
  }
  const onFocus = (): void => {
    focused = true
    onInput()
  }
  const onBlur = (): void => {
    focused = false
    sync()
  }
  const onVis = (): void => sync()
  const capture: AddEventListenerOptions = { capture: true }

  env.document.addEventListener('visibilitychange', onVis)
  env.window.addEventListener('pointerdown', onInput, capture)
  env.window.addEventListener('keydown', onInput, capture)
  env.window.addEventListener('wheel', onInput, capture)
  env.window.addEventListener('focus', onFocus)
  env.window.addEventListener('blur', onBlur)
  sync()
  arm()

  return () => {
    if (timer !== null) clearTimer(timer)
    timer = null
    env.document.removeEventListener('visibilitychange', onVis)
    env.window.removeEventListener('pointerdown', onInput, capture)
    env.window.removeEventListener('keydown', onInput, capture)
    env.window.removeEventListener('wheel', onInput, capture)
    env.window.removeEventListener('focus', onFocus)
    env.window.removeEventListener('blur', onBlur)
    applyDecorativeMotionClass(env.document.documentElement, false)
    publish(false)
  }
}
