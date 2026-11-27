import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { CoachEdgeView } from '@shared/coach-edge'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import { initialCoachState } from '@shared/live-coach/engine'
import type { CoachBriefApi } from '../lib/live-coach/use-coach-brief'
import type { LiveCoachApi } from '../lib/live-coach/use-live-coach'
import { readModuleSource } from '../../../test-helpers/module-source'
import { CoachEdgeQuiet, CoachEdgeSurface } from './CoachEdge'

const view = (over: Partial<CoachEdgeView> = {}): CoachEdgeView => ({
  enabled: true,
  contentProtection: true,
  listening: true,
  stopping: false,
  state: initialCoachState(),
  userPaused: false,
  consentNeeded: false,
  aiReady: true,
  harness: false,
  brief: { shown: false, loading: false, result: null },
  ...over
})
const coachOf = (v: CoachEdgeView): LiveCoachApi => ({
  state: v.state,
  done: vi.fn(),
  notUseful: vi.fn(),
  togglePause: vi.fn(),
  userPaused: v.userPaused,
  consentNeeded: v.consentNeeded,
  answerConsent: vi.fn(),
  enabled: true,
  aiReady: v.aiReady,
  actionNotice: v.actionNotice ?? null
})
const briefOf = (v: CoachEdgeView): CoachBriefApi => ({ ...v.brief, open: vi.fn(), close: vi.fn(), refresh: vi.fn() })
const draw = (v: CoachEdgeView, open: boolean): string =>
  renderToStaticMarkup(
    <CoachEdgeSurface
      view={v}
      coach={coachOf(v)}
      brief={briefOf(v)}
      phase={open ? 'open' : 'shut'}
      onEnter={vi.fn()}
      onLeave={vi.fn()}
    />
  )

describe('the right-edge coach window', () => {
  it('draws no card while the switch is off, so nothing sits beside the top bar', () => {
    const html = renderToStaticMarkup(<CoachEdgeQuiet />)
    expect(html).toBe('')
  })

  it('is a closed handle until the pointer arrives', () => {
    const html = draw(view(), false)
    expect(html).toContain('data-coach-edge="right"')
    expect(html).toContain('data-coach-open="false"')
    expect(html).toContain('data-coach-affordance="right"')
    expect(html).not.toContain('data-live-coach-panel')
  })

  it('puts the pre-meeting recap in the top right card before a call', () => {
    const html = draw(view({ listening: false }), true)
    expect(html).toContain('data-coach-slot="recap"')
    expect(html).toContain('coach-edge__slot--top')
    expect(html).not.toContain('data-coach-slot="coach"')
    expect(html).not.toContain(LIVE_COACH_COPY.edgeWaiting)
  })

  it('shows no coach card during a call until a cue or the consent question', () => {
    const off = { ...initialCoachState(), status: 'off' as const }
    expect(draw(view({ listening: true, state: off }), true)).not.toContain('data-coach-slot="coach"')
    expect(draw(view({ listening: true }), true)).not.toContain(LIVE_COACH_COPY.edgeWaiting)
    expect(draw(view({ consentNeeded: true }), true)).toContain('data-coach-slot="coach"')
    expect(draw(view({ consentNeeded: true }), true)).toContain('coach-edge__slot--lower')
  })

  it('asks for consent first, with identical Accept and Refuse, and shows no cue or question before a yes', () => {
    const html = draw(view({ consentNeeded: true }), true)
    const copy = LIVE_COACH_COPY.consent
    expect(html).toContain(copy.text)
    const classOf = (label: string): string =>
      new RegExp(`<button[^>]*class="([^"]*)"[^>]*>${label}</button>`).exec(html)?.[1] ?? 'missing'
    expect(classOf(copy.accept)).toBe(classOf(copy.refuse))
    expect(classOf(copy.accept)).not.toBe('missing')
    expect(html).not.toContain('data-live-coach-panel')
  })

  it('shows the lower coach card only once a cue is visible', () => {
    const state = initialCoachState()
    const cued = {
      ...state,
      arbiter: {
        ...state.arbiter,
        visible: {
          id: 'c1',
          type: 'pace' as const,
          key: 'c1',
          chip: 'Hand over',
          say: 'What does that look like on your side?',
          why: 'You have talked for a while.',
          createdAtMs: 1,
          evidenceT: null,
          priority: 40
        }
      }
    }
    const html = draw(view({ state: cued }), true)
    expect(html).toContain('data-coach-slot="coach"')
    expect(html).toContain('coach-edge__slot--lower')
    expect(html).toContain('What does that look like on your side?')
    expect(html).not.toContain(LIVE_COACH_COPY.edgeWaiting)
    expect(html).not.toContain(LIVE_COACH_COPY.idle)
  })

  it('before a call it shows the brief button instead of an empty box', () => {
    const html = draw(view({ listening: false }), true)
    expect(html).toContain(LIVE_COACH_COPY.brief.open)
  })

  it('keeps the action notice and does not pin a placement prop', () => {
    const src = readModuleSource(__dirname, './CoachEdge').text
    expect(src).toContain('actionNotice')
    expect(src).toContain('coachEdgeMachineStep')
    expect(src).toContain('isCoachEdgeQuiet')
    expect(src).toContain('CoachEdgeQuiet')
    expect(src).toContain('holdWindowRef')
    expect(src).not.toContain('CoachQuietSlide')
    expect(src).not.toContain('placement=')
    expect(src.match(/onMouseEnter/g)?.length).toBeGreaterThan(0)
    expect(src).not.toMatch(/transcript[^\n]{0,80}onMouseEnter/)
  })
})

describe('coach edge choreography', () => {
  const markup = (
    v: CoachEdgeView,
    phase: 'shut' | 'opening' | 'open' | 'closing',
    hasUnreadCue = false
  ): string =>
    renderToStaticMarkup(
      <CoachEdgeSurface
        {...{
          view: v,
          coach: coachOf(v),
          brief: briefOf(v),
          phase,
          hasUnreadCue,
          onEnter: vi.fn(),
          onLeave: vi.fn(),
          onFocus: vi.fn(),
          onBlur: vi.fn()
        }}
      />
    )

  it('puts the recap at the top and a cue lower, not in one full-height column', () => {
    const brief = markup(view({ listening: false, brief: { shown: true, loading: false, result: null } }), 'open')
    expect(brief).toContain('data-coach-slot="recap"')
    expect(brief).toContain('coach-edge__slot--top')
    expect(brief).toContain('live-coach-surface')
    expect(brief).not.toContain('data-coach-waiting')
    expect(brief).toContain(LIVE_COACH_COPY.brief.title)
    const idle = markup(view({ listening: true }), 'open')
    expect(idle).not.toContain('data-coach-slot="coach"')
    expect(idle).not.toContain('data-coach-waiting')
  })

  it('names the phase, rests as a textless pill, and never takes focus', () => {
    for (const phase of ['shut', 'opening', 'open', 'closing'] as const) {
      const html = markup(view({ listening: false }), phase)
      expect(html).toContain(`data-coach-phase="${phase}"`)
      expect(html).not.toMatch(/autoFocus|autofocus/i)
    }
    const shut = markup(view({ listening: true, stopping: false }), 'shut', true)
    expect(shut).toContain('data-coach-affordance="right"')
    expect(shut).toContain('data-has-cue="true"')
    expect(shut).not.toContain('data-live-coach-panel')
  })
})
