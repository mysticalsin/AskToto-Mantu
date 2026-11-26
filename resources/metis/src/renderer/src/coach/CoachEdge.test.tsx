import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { CoachEdgeView } from '@shared/coach-edge'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import { initialCoachState } from '@shared/live-coach/engine'
import type { CoachBriefApi } from '../lib/live-coach/use-coach-brief'
import type { LiveCoachApi } from '../lib/live-coach/use-live-coach'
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
    <CoachEdgeSurface view={v} coach={coachOf(v)} brief={briefOf(v)} open={open} onEnter={vi.fn()} onLeave={vi.fn()} />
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

  it('says it is waiting when the coach has nothing to show yet during a call', () => {
    const off = { ...initialCoachState(), status: 'off' as const }
    expect(draw(view({ listening: true, state: off }), true)).toContain(LIVE_COACH_COPY.edgeWaiting)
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
  })

  it('before a call it shows the brief button instead of an empty box', () => {
    const html = draw(view({ listening: false }), true)
    expect(html).toContain(LIVE_COACH_COPY.brief.open)
  })
})
