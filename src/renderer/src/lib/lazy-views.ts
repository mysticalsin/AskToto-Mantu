/**
 * The overlay's code-split views, and when their chunks load.
 *
 * Heavy, rarely-first views are code-split so they don't weigh down the overlay's startup. Answer and Copilot
 * pull in Markdown.tsx -> streamdown + shiki/core, which have no reason to parse before the user has asked
 * anything. Settings, History and Review stay lazy too, but load on intent: the pointer resting on (or focus
 * reaching) the control that opens them, or a live meeting for Review. A chunk that loaded first renders
 * synchronously (see preloadableLazy), so a view opened after its intent never shows a loading state.
 */
import { useEffect } from 'react'
import { afterFirstPaint } from './after-first-paint'
import { isLowVisuals } from './decorative-frame-loop'
import { preloadableLazy, type PreloadableView } from './preloadable-lazy'

export { preloadableLazy, type PreloadableView }

const views = {
  settings: preloadableLazy(() => import('../components/Settings').then((m) => ({ default: m.Settings }))),
  review: preloadableLazy(() => import('../components/ReviewPage').then((m) => ({ default: m.ReviewPage }))),
  history: preloadableLazy(() => import('../components/RecallView').then((m) => ({ default: m.RecallView }))),
  agenda: preloadableLazy(() => import('../components/AgendaView').then((m) => ({ default: m.AgendaView }))),
  brain: preloadableLazy(() => import('../components/BrainView').then((m) => ({ default: m.BrainView }))),
  answer: preloadableLazy(() => import('../components/Answer').then((m) => ({ default: m.Answer }))),
  copilot: preloadableLazy(() => import('../components/Copilot').then((m) => ({ default: m.Copilot })))
}

export type LazyViewName = keyof typeof views

export const Settings = views.settings.Component
export const Review = views.review.Component
export const RecallView = views.history.Component
export const AgendaView = views.agenda.Component
export const BrainView = views.brain.Component
export const Answer = views.answer.Component
export const Copilot = views.copilot.Component

export function preloadView(name: LazyViewName): Promise<void> {
  return views[name].preload()
}

/** The Bar controls whose hover or focus says which view is about to open. */
export const VIEW_INTENT_TARGETS: ReadonlyArray<readonly [selector: string, view: LazyViewName]> = [
  ['[data-bar-mark]', 'settings'],
  ['[data-bar-history]', 'history']
]

/** The view a pointer or focus event's target announces, or null. */
export function intentViewFor(target: EventTarget | null): LazyViewName | null {
  if (!target || typeof (target as Element).closest !== 'function') return null
  for (const [selector, view] of VIEW_INTENT_TARGETS) {
    if ((target as Element).closest(selector)) return view
  }
  return null
}

/** Loads a view's chunk the moment its opening control is hovered or focused (HIG: content displays at once). */
export function useViewIntentPreload(
  doc: Document | undefined = typeof document === 'undefined' ? undefined : document
): void {
  useEffect(() => {
    if (!doc) return
    const onIntent = (event: Event): void => {
      const view = intentViewFor(event.target)
      if (view) void preloadView(view)
    }
    doc.addEventListener('pointerover', onIntent, true)
    doc.addEventListener('focusin', onIntent, true)
    return () => {
      doc.removeEventListener('pointerover', onIntent, true)
      doc.removeEventListener('focusin', onIntent, true)
    }
  }, [doc])
}

const SETTINGS_IDLE_WARM_MS = 1500

/** Low and ultra-low tiers skip the background Settings parse: it competes with startup (004 FR-015). */
export function settingsWarmupAllowed(
  deviceTier?: Parameters<typeof isLowVisuals>[0],
  nav?: Parameters<typeof isLowVisuals>[1]
): boolean {
  return !isLowVisuals(deviceTier, nav)
}
/**
 * Idle warm-ups. Answer and Copilot are reachable from the very first keystroke, and their first mount runs in a
 * transition (React #426, see App), so they load once the boot settles. Review loads while a meeting is live:
 * Stop always lands there. Settings warms lazily ~1.5s after first paint on standard hardware so opening
 * Settings lands with the chunk already parsed in memory, while skipping ultra-low-spec machines.
 */
export function useLazyViewWarmup(listening: boolean): void {
  useEffect(() => {
    idle(() => {
      void preloadView('answer')
      void preloadView('copilot')
    }, 120)
    if (!settingsWarmupAllowed()) return
    let timer: ReturnType<typeof setTimeout> | null = null
    let idleHandle: number | null = null
    const cancelPaint = afterFirstPaint(() => {
      timer = setTimeout(() => {
        timer = null
        const win = window as unknown as {
          requestIdleCallback?: (cb: () => void) => number
          cancelIdleCallback?: (id: number) => void
        }
        if (win.requestIdleCallback) {
          idleHandle = win.requestIdleCallback(() => {
            idleHandle = null
            void preloadView('settings')
          })
        } else {
          timer = setTimeout(() => {
            timer = null
            void preloadView('settings')
          }, 250)
        }
      }, SETTINGS_IDLE_WARM_MS)
    })
    return () => {
      cancelPaint()
      if (timer !== null) clearTimeout(timer)
      const cancelIdle = (window as unknown as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback
      if (idleHandle !== null && cancelIdle) cancelIdle(idleHandle)
    }
  }, [])
  useEffect(() => {
    if (listening) idle(() => void preloadView('review'), 1000)
  }, [listening])
}

function idle(run: () => void, fallbackMs: number): void {
  // Answer/Copilot pull Markdown → shiki/core + oniguruma. Wait until the first frame has painted,
  // then idle, so that parse does not land in the startup task.
  afterFirstPaint(() => {
    const ric = (window as unknown as { requestIdleCallback?: (cb: () => void) => number }).requestIdleCallback
    if (ric) ric(run)
    else setTimeout(run, fallbackMs)
  })
}

const SURFACE_LABELS: Readonly<Record<string, string>> = {
  settings: 'Settings',
  history: 'History',
  review: 'Review',
  agenda: 'Agenda',
  brain: 'Mantu Intelligence',
  answer: 'Answer',
  copilot: 'Suggestions',
  transcript: 'Transcript',
  details: 'Details'
}

/** The name a surface's loading state announces ("Loading History"). */
export function surfaceLabel(view: string): string {
  return SURFACE_LABELS[view] ?? 'Métis'
}
