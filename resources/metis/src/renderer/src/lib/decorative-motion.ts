/**
 * Gate for decorative motion that keeps the GPU process awake while the overlay is idle.
 *
 * The resting orb's frame loop and the stealth rim's opacity breathe both ask the compositor for
 * frames even when nobody is using the window. A hidden document, or a visible window with no
 * input for DECORATIVE_IDLE_MS, pauses that chrome. States that animate for a reason (listening,
 * working, searching, connecting) are not decorative and keep their loop.
 */

export const DECORATIVE_IDLE_MS = 2_000
export const DECOR_PAUSED_CLASS = 'metis-decor-paused'

export function decorativeMotionPaused(input: { hidden: boolean; idleForMs: number; idleLimitMs?: number }): boolean {
  if (input.hidden) return true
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

/** Hidden, or no input for `idleMs`, pauses decorative loops. Returns a disposer. */
export function installDecorativeMotionGate(env: DecorativeMotionEnv): () => void {
  const now = env.now ?? (() => performance.now())
  const idleMs = env.idleMs ?? DECORATIVE_IDLE_MS
  const setTimer = env.setTimer ?? ((callback, ms) => setTimeout(callback, ms))
  const clearTimer = env.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>))
  let lastInput = now()
  let timer: unknown = null

  const sync = (): void => {
    const hidden = env.document.visibilityState === 'hidden'
    const next = decorativeMotionPaused({ hidden, idleForMs: now() - lastInput, idleLimitMs: idleMs })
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
  const onVis = (): void => sync()
  const capture: AddEventListenerOptions = { capture: true }

  env.document.addEventListener('visibilitychange', onVis)
  env.window.addEventListener('pointerdown', onInput, capture)
  env.window.addEventListener('pointermove', onInput, capture)
  env.window.addEventListener('keydown', onInput, capture)
  env.window.addEventListener('wheel', onInput, capture)
  sync()
  arm()

  return () => {
    if (timer !== null) clearTimer(timer)
    timer = null
    env.document.removeEventListener('visibilitychange', onVis)
    env.window.removeEventListener('pointerdown', onInput, capture)
    env.window.removeEventListener('pointermove', onInput, capture)
    env.window.removeEventListener('keydown', onInput, capture)
    env.window.removeEventListener('wheel', onInput, capture)
    applyDecorativeMotionClass(env.document.documentElement, false)
    publish(false)
  }
}
