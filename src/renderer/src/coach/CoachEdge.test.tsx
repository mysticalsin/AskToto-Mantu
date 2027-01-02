import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { CoachEdgeView } from '@shared/coach-edge'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import { initialCoachState } from '@shared/live-coach/engine'
import type { CoachBriefApi } from '../lib/live-coach/use-coach-brief'
import type { LiveCoachApi } from '../lib/live-coach/use-live-coach'
import { readModuleSource } from '../../../test-helpers/module-source'
import { CoachEdgeSurface } from './CoachEdge'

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
  context: null,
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
  it('is a closed handle until the pointer arrives', () => {
    const html = draw(view(), false)
    expect(html).toContain('data-coach-edge="right"')
    expect(html).toContain('data-coach-open="false"')
    expect(html).toContain('data-coach-affordance="right"')
    expect(html).not.toContain('data-live-coach-panel')
  })

  it('says it is waiting when no call is live, so the open window is never blank', () => {
    const html = draw(view({ listening: false }), true)
    expect(html).toContain('data-coach-waiting')
    expect(html).toContain(LIVE_COACH_COPY.edgeWaiting)
  })

  it('never tells the user it is waiting for a call while listening is active, and offers a turn-on button after refusal', () => {
    const off = { ...initialCoachState(), status: 'off' as const }
    const startingHtml = draw(view({ listening: true, state: off }), true)
    expect(startingHtml).toContain('data-coach-live-off')
    expect(startingHtml).toContain(LIVE_COACH_COPY.edgeStarting)
    expect(startingHtml).not.toContain(LIVE_COACH_COPY.edgeWaiting)

    const refusedHtml = draw(view({ listening: true, state: off, consentRefused: true }), true)
    expect(refusedHtml).toContain('data-coach-live-off')
    expect(refusedHtml).toContain('data-coach-turn-on')
    expect(refusedHtml).toContain(LIVE_COACH_COPY.edgeRefused)
    expect(refusedHtml).toContain(LIVE_COACH_COPY.edgeTurnOn)
    expect(refusedHtml).not.toContain(LIVE_COACH_COPY.edgeWaiting)
  })

  it('shows no waiting line over the consent gate or a live panel', () => {
    expect(draw(view({ consentNeeded: true }), true)).not.toContain('data-coach-waiting')
    expect(draw(view({ listening: true }), true)).not.toContain('data-coach-waiting')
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

  it('shows the panel inside the edge window once consent is recorded, and it is never blank', () => {
    const html = draw(view(), true)
    expect(html).toContain('data-coach-open="true"')
    expect(html).toContain('data-live-coach-panel')
    expect(html).toContain(LIVE_COACH_COPY.idle)
    expect(html).toContain('coach-edge__header')
    expect(html).toContain('coach-edge__lock')
    expect(html).toContain('data-coach-lock')
    expect(html).toContain('data-locked="false"')
    expect(html).toContain('coach-edge__fold')
    expect(html).toContain('data-coach-visibility="private"')
    expect(html).toContain('Private')

    const visibleHtml = draw(view({ contentProtection: false }), true)
    expect(visibleHtml).toContain('data-coach-visibility="visible"')
    expect(visibleHtml).toContain('Visible')

    const lockedHtml = renderToStaticMarkup(
      <CoachEdgeSurface
        view={view()}
        coach={coachOf(view())}
        brief={briefOf(view())}
        phase="open"
        locked
        onToggleLock={vi.fn()}
        onEnter={vi.fn()}
        onLeave={vi.fn()}
      />
    )
    expect(lockedHtml).toContain('data-locked="true"')
    expect(lockedHtml).toContain('aria-pressed="true"')
    expect(lockedHtml).toContain('Locked')
  })

  it('the visibility badge of a locked setting says the state and who manages it, not to press the eye', () => {
    const html = draw(view({ contentProtection: false, shareLocked: true }), true)
    expect(html).toContain('title="Visible in screen share: managed by your organization"')
    expect(html).not.toContain('eye icon')
  })

  it('says only you can see the coach and the scratchpad only while the window is hidden from screen share', () => {
    const pad = {
      open: true,
      notes: [],
      earlier: [],
      draft: '',
      saving: false,
      savedFlag: false,
      onToggleOpen: vi.fn(),
      onClose: vi.fn(),
      onDraftChange: vi.fn(),
      onAddBullet: vi.fn(),
      onRemoveBullet: vi.fn(),
      onRemoveEarlier: vi.fn()
    }
    const withPad = (v: CoachEdgeView): string =>
      renderToStaticMarkup(
        <CoachEdgeSurface
          view={v}
          coach={coachOf(v)}
          brief={briefOf(v)}
          phase="open"
          scratchpad={pad}
          onEnter={vi.fn()}
          onLeave={vi.fn()}
        />
      )
    const shared = withPad(view({ contentProtection: false }))
    expect(shared).not.toContain(LIVE_COACH_COPY.lock)
    expect(shared).not.toContain('Hidden from screen share')
    expect(shared).toContain(LIVE_COACH_COPY.unprotected.button)
    expect(shared.split(LIVE_COACH_COPY.unprotected.text)).toHaveLength(3)
    const hidden = withPad(view({ contentProtection: true }))
    expect(hidden).toContain(LIVE_COACH_COPY.lock)
    expect(hidden).toContain('Hidden from screen share')
    expect(hidden).not.toContain(LIVE_COACH_COPY.unprotected.text)
  })

  it('before a call it shows the brief button instead of an empty box', () => {
    const html = draw(view({ listening: false }), true)
    expect(html).toContain(LIVE_COACH_COPY.brief.open)
  })

  it('keeps the action notice and does not pin a placement prop', () => {
    const src = readModuleSource(__dirname, './CoachEdge').text
    expect(src).toContain('actionNotice')
    expect(src).toContain('coachEdgeMachineStep')
    expect(src).toContain("act('nudge-now')")
    expect(src).not.toContain('placement=')
    expect(src.match(/onMouseEnter/g)).toHaveLength(1)
    expect(src).not.toMatch(/transcript[^\n]{0,80}onMouseEnter/)
  })
})

describe('coach edge choreography', () => {
  const markup = (v: CoachEdgeView, phase: 'shut' | 'opening' | 'open' | 'closing', hasUnreadCue = false): string =>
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

  it('wraps waiting, the pre-call brief and the live panel in one opaque surface', () => {
    const waiting = markup(view({ listening: false }), 'open')
    expect(waiting).toContain('coach-edge__surface')
    expect(waiting).toContain('live-coach-surface')
    expect(waiting).toContain('data-coach-waiting')
    const brief = markup(view({ listening: false, brief: { shown: true, loading: false, result: null } }), 'open')
    expect(brief).toContain('coach-edge__surface')
    expect(brief).not.toContain('data-coach-waiting')
    expect(brief).toContain(LIVE_COACH_COPY.brief.title)
    const live = markup(view({ listening: true }), 'open')
    expect(live).toContain('data-live-coach-panel')
    expect(live).not.toContain('data-coach-waiting')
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

  it('never hides LiveCoachMount during a live call even if activeTool is set, and shows pinned idle scratchpad', () => {
    const liveWithTool = renderToStaticMarkup(
      <CoachEdgeSurface
        view={view({ listening: true })}
        coach={coachOf(view({ listening: true }))}
        brief={briefOf(view({ listening: true }))}
        phase="open"
        activeTool="prep"
        onToggleTool={vi.fn()}
        onEnter={vi.fn()}
        onLeave={vi.fn()}
        onKeyDown={vi.fn()}
        foldCoach={vi.fn()}
      />
    )
    expect(liveWithTool).toContain('data-live-coach-panel')
    expect(liveWithTool).not.toContain('data-coach-edge-prep-panel')

    const idleWithPinnedNote = renderToStaticMarkup(
      <CoachEdgeSurface
        view={view({ listening: false })}
        coach={coachOf(view({ listening: false }))}
        brief={briefOf(view({ listening: false }))}
        phase="open"
        activeTool="prep"
        onToggleTool={vi.fn()}
        scratchpad={{
          open: true,
          notes: ['Pinned Airbus brief'],
          earlier: [],
          draft: '',
          saving: false,
          savedFlag: true,
          onToggleOpen: vi.fn(),
          onClose: vi.fn(),
          onDraftChange: vi.fn(),
          onAddBullet: vi.fn(),
          onRemoveBullet: vi.fn(),
          onRemoveEarlier: vi.fn()
        }}
        onEnter={vi.fn()}
        onLeave={vi.fn()}
        onKeyDown={vi.fn()}
        foldCoach={vi.fn()}
      />
    )
    expect(idleWithPinnedNote).toContain('data-coach-edge-prep-panel')
    expect(idleWithPinnedNote).toContain('data-coach-edge-prep-toggle')
    expect(idleWithPinnedNote).toContain('Prep a meeting')
    expect(idleWithPinnedNote).not.toContain('Try Coach')
    expect(idleWithPinnedNote).not.toContain('data-coach-edge-demo-toggle')
    expect(idleWithPinnedNote).not.toContain('max-h-[340px]')
    expect(idleWithPinnedNote).toContain('Pinned Airbus brief')
  })
})
