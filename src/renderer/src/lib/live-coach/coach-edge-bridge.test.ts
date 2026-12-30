import { describe, expect, it, vi } from 'vitest'
import { COACH_EDGE_ACTIONS, COACH_EDGE_OFF, isCoachEdgeLive } from '@shared/coach-edge'
import { initialCoachState } from '@shared/live-coach/engine'
import { applyCoachEdgeAction, coachEdgeOff, coachEdgeView } from './coach-edge-bridge'
import type { LiveCoachApi } from './use-live-coach'
import type { CoachBriefApi } from './use-coach-brief'

const handlers = () => ({
  coach: { done: vi.fn(), notUseful: vi.fn(), togglePause: vi.fn(), answerConsent: vi.fn() },
  brief: { open: vi.fn(), close: vi.fn(), refresh: vi.fn() },
  hideIt: vi.fn()
})

describe('the overlay side of the edge coach', () => {
  it('publishes plain data with the switch on, and the explicit off view when it is off', () => {
    const coach = {
      state: initialCoachState(),
      userPaused: false,
      consentNeeded: true,
      enabled: true,
      aiReady: undefined,
      done() {},
      notUseful() {},
      togglePause() {},
      answerConsent() {},
      actionNotice: 'failed'
    } as unknown as LiveCoachApi
    const brief = { shown: true, loading: false, result: { kind: 'empty' } } as unknown as CoachBriefApi
    const v = coachEdgeView({ coach, brief, listening: true, stopping: false, contentProtection: true })
    expect(isCoachEdgeLive(v)).toBe(true)
    expect(v).toMatchObject({
      consentNeeded: true,
      aiReady: null,
      harness: false,
      actionNotice: 'failed',
      brief: { shown: true }
    })
    expect(structuredClone(v)).toEqual(v)
    expect(v.context).toBeNull()
    const again = { coach, brief, listening: true, stopping: false, contentProtection: true }
    const northwind = {
      kind: 'ready' as const,
      company: 'Northwind Example',
      accountId: 'northwind-example',
      people: [],
      deals: [],
      meetings: [],
      wins: [],
      news: [],
      newsGap: 'no-cached-news' as const
    }
    expect(coachEdgeView({ ...again, context: northwind }).context).toEqual(northwind)
    expect(coachEdgeView({ ...again, coach: { ...coach, actionNotice: 'asking' } }).actionNotice).toBe('asking')
    expect(coachEdgeView({ ...again, coach: { ...coach, actionNotice: null } }).actionNotice).toBeNull()
    expect(coachEdgeView({ ...again, coach: { ...coach, actionNotice: 'nope' as 'failed' } }).actionNotice).toBeNull()
    expect(v).not.toHaveProperty('shareLocked')
    expect(coachEdgeView({ ...again, shareLocked: true }).shareLocked).toBe(true)
    expect(coachEdgeOff()).toBe(COACH_EDGE_OFF)
    expect(isCoachEdgeLive(coachEdgeOff())).toBe(false)
  })

  it('maps every tap from the edge window onto the coach and the brief', () => {
    const h = handlers()
    for (const a of COACH_EDGE_ACTIONS) applyCoachEdgeAction(a, h)
    expect(h.coach.done).toHaveBeenCalledOnce()
    expect(h.coach.notUseful).toHaveBeenCalledOnce()
    expect(h.coach.togglePause).toHaveBeenCalledOnce()
    expect(h.coach.answerConsent.mock.calls).toEqual([[true], [false]])
    expect(h.brief.open).toHaveBeenCalledOnce()
    expect(h.brief.close).toHaveBeenCalledOnce()
    expect(h.brief.refresh).toHaveBeenCalledOnce()
    expect(h.hideIt).toHaveBeenCalledOnce()
  })

  it('pauses and resumes the cue when the edge window holds it', () => {
    const h = handlers()
    const setHold = vi.fn()
    const withHold = { ...h, coach: { ...h.coach, setHold } }
    applyCoachEdgeAction('hover-pause', withHold)
    applyCoachEdgeAction('hover-resume', withHold)
    expect(setHold.mock.calls).toEqual([[true], [false]])
    expect(() => applyCoachEdgeAction('hover-pause', handlers())).not.toThrow()
    expect(() => applyCoachEdgeAction('hover-resume', handlers())).not.toThrow()
  })

  it('forwards nudge-now to coach.nudgeNow when provided', () => {
    const h = handlers()
    const nudgeNow = vi.fn()
    applyCoachEdgeAction('nudge-now', { ...h, coach: { ...h.coach, nudgeNow } })
    expect(nudgeNow).toHaveBeenCalledOnce()
    expect(() => applyCoachEdgeAction('nudge-now', handlers())).not.toThrow()
  })

  it('forwards structured prep-company and ask-deeper payloads', () => {
    const h = handlers()
    const prepCompany = vi.fn()
    const askDeeper = vi.fn()
    applyCoachEdgeAction({ type: 'prep-company', company: '  Airbus ', seq: 4 }, { ...h, prepCompany, askDeeper })
    expect(prepCompany).toHaveBeenCalledWith('Airbus', 4)
    applyCoachEdgeAction(
      { type: 'ask-deeper', say: 'Ask about rollout.', chip: 'Counter', citation: 'BBC, 8 Dec', why: 'Objection.' },
      { ...h, prepCompany, askDeeper }
    )
    expect(askDeeper).toHaveBeenCalledWith({
      say: 'Ask about rollout.',
      chip: 'Counter',
      citation: 'BBC, 8 Dec',
      why: 'Objection.'
    })
  })

  it('ignores a tap it does not know, so a consent can only come from Accept', () => {
    const h = handlers()
    for (const bad of ['consent', 'accept', '', null, 5, { type: 'consent-accept' }]) applyCoachEdgeAction(bad, h)
    expect(h.coach.answerConsent).not.toHaveBeenCalled()
    expect(h.coach.done).not.toHaveBeenCalled()
  })

  it('publishes the scratchpad and hands its taps to the overlay', () => {
    const h = { ...handlers(), noteAdd: vi.fn(), noteRemove: vi.fn() }
    applyCoachEdgeAction({ type: 'note-add', text: 'one' }, h)
    applyCoachEdgeAction({ type: 'note-remove', index: 2 }, h)
    applyCoachEdgeAction({ type: 'note-add', text: 'two\nlines' }, h)
    applyCoachEdgeAction({ type: 'note-remove', index: -1 }, h)
    expect(h.noteAdd.mock.calls).toEqual([['one']])
    expect(h.noteRemove.mock.calls).toEqual([[2]])
  })
})
