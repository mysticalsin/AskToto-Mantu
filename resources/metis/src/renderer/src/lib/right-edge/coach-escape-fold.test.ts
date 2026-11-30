/**
 * Escape and Fold park the coach dock.
 * Escape parks the coach and returns focus to the coach toggle.
 * Fold uses that same park. The coach surface does not close the overlay dock.
 * Reopening restores the same view.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { coachEdgeMachineStep, initialCoachEdgeMachine } from '@shared/coach-edge-machine'
import { initialCoachState, type CoachState } from '@shared/live-coach/engine'
import type { CoachCue } from '@shared/live-coach/types'
import type { CoachEdgeView } from '@shared/coach-edge'

function readSource(dir: string, base: string, ext: string): string {
  return readFileSync(join(dir, `${base}.${ext}`), 'utf8')
}

const coach = readSource(join(__dirname, '..', '..', 'coach'), 'CoachEdge', 'tsx')
const hook = readSource(__dirname, 'use-coach-panel', 'ts')

const cue: CoachCue = {
  id: 'c1',
  type: 'pace',
  key: 'c1',
  chip: 'Hand over',
  say: 'What does that look like on your side?',
  why: 'You have talked for a while.',
  createdAtMs: 1,
  evidenceT: null,
  priority: 40
}

function view(over: Partial<CoachEdgeView> = {}): CoachEdgeView {
  return {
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
  }
}

function withCue(id = 'c1'): CoachEdgeView {
  const state: CoachState = initialCoachState()
  return view({ state: { ...state, arbiter: { ...state.arbiter, visible: { ...cue, id } } } })
}

describe('Escape and Fold park the coach', () => {
  it('parks and returns focus to the coach toggle instead of closing the dock', () => {
    expect(coach).not.toContain('closeRightEdgeDock')
    expect(hook).not.toContain('closeRightEdgeDock')
    expect(coach).toContain('aria-label="Fold"')
    expect(coach).toContain('foldCoach(')
    expect(coach).toContain('data-coach-toggle')
    expect(coach).toContain('onKeyDown={onCoachKey}')
    expect(hook).toContain('coachEdge.park()')
    expect(hook).toContain("querySelector('[data-coach-toggle]')")
    expect(hook).toContain('toggleBtn.focus()')
    expect(hook).toContain('event.stopPropagation()')
    expect(hook).toMatch(/if \(event\.key !== 'Escape'\) return[\s\S]*foldCoach\(event\.currentTarget\)/)
    // A view that arrives under a still pointer must not undo Fold.
    expect(coach).toMatch(/!machineRef\.current\.folded/)
  })

  it('Escape while composing does not park', () => {
    expect(hook).toMatch(/isComposing/)
    expect(hook).toMatch(/keyCode === 229/)
  })

  it('Fold shuts an open coach and keeps the view so a later open restores it', () => {
    let state = coachEdgeMachineStep(initialCoachEdgeMachine(), { type: 'view', view: withCue() }).state
    state = coachEdgeMachineStep(state, { type: 'enter-done' }).state
    state = coachEdgeMachineStep(state, { type: 'first-open-elapsed' }).state
    expect(state.phase).toBe('open')
    const folded = coachEdgeMachineStep(state, { type: 'fold' })
    expect(folded.state.folded).toBe(true)
    expect(folded.state.view?.enabled).toBe(true)
    expect(folded.state.phase === 'closing' || folded.state.phase === 'shut').toBe(true)
    const shut =
      folded.state.phase === 'shut' ? folded : coachEdgeMachineStep(folded.state, { type: 'exit-done' })
    expect(shut.state.phase).toBe('shut')
    expect(shut.state.view).toEqual(state.view)
    const restored = coachEdgeMachineStep(shut.state, { type: 'pointer-enter' })
    expect(restored.state.folded).toBe(false)
    expect(restored.state.phase === 'opening' || restored.state.phase === 'open').toBe(true)
    expect(restored.state.view).toEqual(state.view)
  })

  it('a cue, a consent question, or a blank view does not reopen a folded coach', () => {
    let state = coachEdgeMachineStep(initialCoachEdgeMachine(), { type: 'view', view: withCue() }).state
    state = coachEdgeMachineStep(state, { type: 'enter-done' }).state
    state = coachEdgeMachineStep(state, { type: 'fold' }).state
    if (state.phase !== 'shut') state = coachEdgeMachineStep(state, { type: 'exit-done' }).state
    const cued = coachEdgeMachineStep(state, { type: 'view', view: withCue('c2') })
    expect(cued.state.phase).toBe('shut')
    expect(cued.state.folded).toBe(true)
    const consent = coachEdgeMachineStep(state, {
      type: 'view',
      view: view({ consentNeeded: true, listening: true })
    })
    expect(consent.state.phase).toBe('shut')
    const blank = coachEdgeMachineStep(initialCoachEdgeMachine(), { type: 'fold' })
    expect(blank.state.phase).toBe('shut')
    expect(blank.state.folded).toBe(true)
  })

  it('switching the coach off forgets the fold so the next session can show', () => {
    let state = coachEdgeMachineStep(initialCoachEdgeMachine(), { type: 'view', view: view() }).state
    state = coachEdgeMachineStep(state, { type: 'fold' }).state
    const off = coachEdgeMachineStep(state, { type: 'view', view: null })
    expect(off.state.folded).toBe(false)
    expect(off.state.phase).toBe('shut')
  })
})
