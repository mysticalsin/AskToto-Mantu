import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import { initialCoachState } from '@shared/live-coach/engine'
import { coachEdgeView } from '../lib/live-coach/coach-edge-bridge'
import type { CoachBriefApi } from '../lib/live-coach/use-coach-brief'
import type { LiveCoachApi } from '../lib/live-coach/use-live-coach'
import { LiveCoachMount } from '../components/live-coach/LiveCoachMount'
import { elementsOf, mountComponent } from '../test-helpers/hook-runtime'
import { CoachEdge, CoachEdgeSurface } from './CoachEdge'

vi.mock('react', async (original) =>
  (await import('../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

describe('a published action notice in the edge window', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('shows the failed notice the overlay published', async () => {
    let onView: (payload: unknown) => void = () => undefined
    vi.stubGlobal('window', {
      setTimeout: () => 0,
      clearTimeout: () => undefined,
      toto: {
        coachEdge: {
          onView: (cb: (payload: unknown) => void) => {
            onView = cb
            return () => undefined
          },
          open: () => undefined,
          shut: () => undefined,
          act: () => undefined
        }
      }
    })
    const mounted = mountComponent(() => CoachEdge(), {})
    const coach = {
      state: initialCoachState(),
      userPaused: false,
      consentNeeded: false,
      enabled: true,
      aiReady: true,
      actionNotice: 'failed',
      done() {},
      notUseful() {},
      togglePause() {},
      answerConsent() {},
      confirmAction() {}
    } as LiveCoachApi
    const brief = {
      shown: false,
      loading: false,
      result: null,
      open() {},
      close() {},
      refresh() {}
    } as CoachBriefApi
    onView(coachEdgeView({ coach, brief, listening: true, stopping: false, contentProtection: true }))
    await mounted.settle()
    const surface = mounted.byType(CoachEdgeSurface)[0]
    expect(surface).toBeDefined()
    const html = renderToStaticMarkup(createElement(CoachEdgeSurface, surface!.props))
    expect(html).toContain('data-live-coach-action-notice')
    expect(html).toContain(LIVE_COACH_COPY.sources.actionFailed)
    mounted.unmount()
  })

  it('shows nothing when the published notice is not asking or failed', async () => {
    let onView: (payload: unknown) => void = () => undefined
    vi.stubGlobal('window', {
      setTimeout: () => 0,
      clearTimeout: () => undefined,
      toto: {
        coachEdge: {
          onView: (cb: (payload: unknown) => void) => {
            onView = cb
            return () => undefined
          },
          open: () => undefined,
          shut: () => undefined,
          act: () => undefined
        }
      }
    })
    const mounted = mountComponent(() => CoachEdge(), {})
    const coach = {
      state: initialCoachState(),
      userPaused: false,
      consentNeeded: false,
      enabled: true,
      aiReady: true,
      actionNotice: 'failed',
      done() {},
      notUseful() {},
      togglePause() {},
      answerConsent() {},
      confirmAction() {}
    } as LiveCoachApi
    const brief = {
      shown: false,
      loading: false,
      result: null,
      open() {},
      close() {},
      refresh() {}
    } as CoachBriefApi
    const view = coachEdgeView({ coach, brief, listening: true, stopping: false, contentProtection: true })
    onView({ ...view, actionNotice: 'nope' })
    await mounted.settle()
    const surface = mounted.byType(CoachEdgeSurface)[0]
    const html = renderToStaticMarkup(createElement(CoachEdgeSurface, surface!.props))
    expect(html).not.toContain('data-live-coach-action-notice')
    expect(html).not.toContain(LIVE_COACH_COPY.sources.actionAsked)
    mounted.unmount()
  })

  it('sends Hide it to the overlay from the warning, and offers no button when the setting is locked', async () => {
    let onView: (payload: unknown) => void = () => undefined
    const acted: unknown[] = []
    vi.stubGlobal('window', {
      setTimeout: () => 0,
      clearTimeout: () => undefined,
      toto: {
        coachEdge: {
          onView: (cb: (payload: unknown) => void) => {
            onView = cb
            return () => undefined
          },
          open: () => undefined,
          shut: () => undefined,
          act: (action: unknown) => void acted.push(action)
        }
      }
    })
    const mounted = mountComponent(() => CoachEdge(), {})
    const coach = {
      state: { ...initialCoachState(), status: 'on' },
      userPaused: false,
      consentNeeded: false,
      done() {},
      notUseful() {},
      togglePause() {},
      answerConsent() {}
    } as LiveCoachApi
    const brief = { shown: false, loading: false, result: null, open() {}, close() {}, refresh() {} } as CoachBriefApi
    const view = coachEdgeView({ coach, brief, listening: true, stopping: false, contentProtection: false })
    const mountProps = async (next: unknown): Promise<Record<string, unknown>> => {
      onView(next)
      await mounted.settle()
      const surface = mounted.byType(CoachEdgeSurface)[0]!
      return elementsOf(CoachEdgeSurface(surface.props as Parameters<typeof CoachEdgeSurface>[0])).find(
        (el) => el.type === LiveCoachMount
      )!.props
    }
    const open = await mountProps(view)
    expect(open.hidden).toBe(false)
    ;(open.onHideIt as () => void)()
    expect(acted).toContain('hide-it')
    const locked = await mountProps({ ...view, shareLocked: true })
    expect(locked.onHideIt).toBeUndefined()
    mounted.unmount()
  })
})
