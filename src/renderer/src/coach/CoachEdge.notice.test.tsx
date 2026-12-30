import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import { initialCoachState } from '@shared/live-coach/engine'
import { coachEdgeView } from '../lib/live-coach/coach-edge-bridge'
import type { CoachBriefApi } from '../lib/live-coach/use-coach-brief'
import type { LiveCoachApi } from '../lib/live-coach/use-live-coach'
import { FloatingScratchpadView, type FloatingScratchpadViewProps } from '../components/FloatingScratchpad'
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

describe('the scratchpad in the edge window', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('shows the notes of the running meeting and sends what is typed to the overlay', async () => {
    let onView: (payload: unknown) => void = () => undefined
    const acted: unknown[] = []
    const stored = new Map([['metis.coach.scratchpad', JSON.stringify(['a note of 2.21', '  ', 'another one'])]])
    vi.stubGlobal('window', {
      setTimeout: () => 0,
      clearTimeout: () => undefined,
      localStorage: {
        getItem: (key: string) => stored.get(key) ?? null,
        setItem: (key: string, value: string) => void stored.set(key, value),
        removeItem: (key: string) => void stored.delete(key)
      },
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
      state: initialCoachState(),
      userPaused: false,
      consentNeeded: false,
      done() {},
      notUseful() {},
      togglePause() {},
      answerConsent() {}
    } as LiveCoachApi
    const brief = { shown: false, loading: false, result: null, open() {}, close() {}, refresh() {} } as CoachBriefApi
    const view = coachEdgeView({ coach, brief, listening: true, stopping: false, contentProtection: true })
    const pad = async (): Promise<FloatingScratchpadViewProps> => {
      await mounted.settle()
      return mounted.byType(CoachEdgeSurface)[0]!.props.scratchpad as FloatingScratchpadViewProps
    }
    onView(view)
    expect((await pad()).notes).toEqual([])
    ;(await pad()).onDraftChange('  ask about\tthe renewal ')
    await (await pad()).onAddBullet()
    expect(acted).toContainEqual({ type: 'note-add', text: 'ask about the renewal' })
    onView({ ...view, scratchpad: { notes: ['ask about the renewal'], saved: true } })
    const shown = await pad()
    expect(shown.notes).toEqual(['ask about the renewal'])
    expect(shown.savedFlag).toBe(true)
    await shown.onRemoveBullet(0)
    expect(acted).toContainEqual({ type: 'note-remove', index: 0 })
    // The notes of a version that kept them for no meeting in particular stay readable until the person removes them.
    expect(shown.earlier).toEqual(['a note of 2.21', 'another one'])
    const html = renderToStaticMarkup(createElement(FloatingScratchpadView, { ...shown, open: true, hidden: true }))
    expect(html).toContain('From before notes were saved with their meeting')
    expect(html).toContain('aria-label="Remove earlier note 2"')
    shown.onRemoveEarlier(0)
    expect((await pad()).earlier).toEqual(['another one'])
    expect([...stored.values()]).toEqual([JSON.stringify(['another one'])])
    ;(await pad()).onRemoveEarlier(0)
    expect((await pad()).earlier).toEqual([])
    expect(stored.size).toBe(0)
    mounted.unmount()
  })
})

describe('a company lookup answered through the edge window', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('passes on which sources could not be reached, and that none could be asked', async () => {
    let onView: (payload: unknown) => void = () => undefined
    const acts: Array<{ type: string; seq?: number }> = []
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
          act: (action: { type: string; seq?: number }) => acts.push(action)
        }
      }
    })
    const mounted = mountComponent(() => CoachEdge(), {})
    const coach = { state: initialCoachState(), enabled: true, aiReady: true } as LiveCoachApi
    const brief = { shown: false, loading: false, result: null } as CoachBriefApi
    const view = coachEdgeView({ coach, brief, listening: false, stopping: false, contentProtection: true })
    onView(view)
    await mounted.settle()
    const lookup = mounted.byType(CoachEdgeSurface)[0]!.props.onLookupCompany as (c: string) => Promise<unknown>
    const reply = lookup('Contoso')
    const seq = acts.find((a) => a.type === 'prep-company')!.seq
    onView({
      ...view,
      prep: { company: 'Contoso', phase: 'empty', brief: null, failed: ['Wikipedia'], unasked: true, seq }
    })
    await mounted.settle()
    await expect(reply).resolves.toEqual({ kind: 'empty', brief: null, failed: ['Wikipedia'], unasked: true })
    mounted.unmount()
  })
})
