/**
 * Stop tour compositor work after onboarding completes.
 *
 * The poster bed, the Act 1 chrome, the kinetic canvas, and a still-playing hero video keep the
 * GPU process awake if they outlive the tour. Settling removes those leftovers and marks the page
 * so CSS holds hero and grid animations. Replay clears the mark. The onboarding modules stay as
 * they are. `METIS_PERF_ONBOARDING_COMPOSITOR_OFF=1` removes only the poster bed.
 */
import {
  onboardingCompositorOff,
  type OnboardingCompositorSources
} from '@shared/perf-onboarding-compositor'

export const ONBOARDING_SETTLED_CLASS = 'metis-onboarding-settled'

export interface CompositorNode {
  remove?: () => void
  pause?: () => void
}

export interface CompositorDocument {
  documentElement: { classList: { add(name: string): void; remove(name: string): void } }
  getElementById(id: string): CompositorNode | null
  querySelectorAll(selector: string): ArrayLike<CompositorNode>
}

function readSources(): OnboardingCompositorSources {
  const host = globalThis as {
    process?: { env?: Record<string, string | undefined>; argv?: readonly string[] }
    metisPerf?: { onboardingCompositorOff?: boolean }
  }
  return {
    envValue: host.process?.env?.METIS_PERF_ONBOARDING_COMPOSITOR_OFF,
    argv: host.process?.argv,
    bridged: host.metisPerf?.onboardingCompositorOff === true
  }
}

function each(list: ArrayLike<CompositorNode>, visit: (node: CompositorNode) => void): void {
  for (let i = 0; i < list.length; i += 1) visit(list[i]!)
}

/**
 * `done` false clears the settled mark and leaves the tour alone.
 * `boot` true means this page is still the exclusive tour: only the poster bed may go.
 * A boolean third argument is that flag. An object third argument is the kill-switch sources.
 */
export function settleCompletedOnboardingCompositor(
  doc: CompositorDocument,
  done: boolean,
  sources?: OnboardingCompositorSources | boolean,
  boot = false
): void {
  const exclusiveBoot = typeof sources === 'boolean' ? sources : boot
  const named = typeof sources === 'boolean' ? undefined : sources
  if (exclusiveBoot) {
    if (!done) return
    try {
      doc.getElementById('boot-bed')?.remove?.()
    } catch {
      /* the bed was already gone */
    }
    return
  }
  if (!done) {
    doc.documentElement.classList.remove(ONBOARDING_SETTLED_CLASS)
    return
  }
  try {
    doc.getElementById('boot-bed')?.remove?.()
  } catch {
    /* the bed was already gone */
  }
  if (onboardingCompositorOff(named ?? readSources())) return
  doc.documentElement.classList.remove('exclusive-onboarding-boot')
  try {
    doc.getElementById('act1-boot-chrome')?.remove?.()
  } catch {
    /* chrome was already gone */
  }
  doc.documentElement.classList.add(ONBOARDING_SETTLED_CLASS)
  each(doc.querySelectorAll('.onboard-kinetic-grid canvas'), (node) => {
    try {
      node.remove?.()
    } catch {
      /* detached already */
    }
  })
  each(doc.querySelectorAll('.onboard-hero-video video, .onboard-stage video'), (node) => {
    try {
      node.pause?.()
    } catch {
      /* a video that cannot pause stays as it is */
    }
  })
}
