import { describe, expect, it } from 'vitest'
import {
  COACH_EDGE_CLOSE_FALLBACK_MS,
  COACH_EDGE_ENTER_FALLBACK_MS,
  type CoachEdgeMachineState,
  coachEdgeMachineStep,
  initialCoachEdgeMachine
} from './coach-edge-machine'
import type { CoachEdgeView } from './coach-edge'
import { initialCoachState } from './live-coach/engine'
import type { CoachCue } from './live-coach/types'

const names = (effects: { type: string }[]): string[] => effects.map((effect) => effect.type)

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

const cue = (id: string): CoachCue => ({
  id,
  type: 'pace',
  key: id,
  chip: 'Hand over',
  say: 'What does that look like on your side?',
  why: 'You have talked for a while.',
  createdAtMs: 1,
  evidenceT: null,
  priority: 40
})

const withCue = (id: string, over: Partial<CoachEdgeView> = {}): CoachEdgeView => {
  const state = initialCoachState()
  return view({
    ...over,
    state: { ...state, arbiter: { ...state.arbiter, visible: cue(id) } }
  })
}

const step = (state: CoachEdgeMachineState, event: Parameters<typeof coachEdgeMachineStep>[1]) =>
  coachEdgeMachineStep(state, event)

/** Open on a cue, with the first-open timer already finished, so later closes are the cue's own. */
function openOnCue(id = 'cue-1'): CoachEdgeMachineState {
  let state = initialCoachEdgeMachine()
  state = step(state, { type: 'view', view: withCue(id) }).state
  state = step(state, { type: 'enter-done' }).state
  state = step(state, { type: 'first-open-elapsed' }).state
  return state
}

describe('coach edge machine', () => {
  it('pops open for a new cue, glides shut when it clears, and only then shrinks the window', () => {
    const opened = step(initialCoachEdgeMachine(), { type: 'view', view: withCue('cue-1') })
    expect(opened.state.phase).toBe('opening')
    expect(names(opened.effects)).toContain('open-window')
    expect(names(opened.effects)).not.toContain('shut-window')
    expect(opened.state.cueOpenId).toBe('cue-1')
    expect(opened.state.hasUnreadCue).toBe(false)

    const shown = step(opened.state, { type: 'enter-done' })
    expect(shown.state.phase).toBe('open')
    const still = step(shown.state, { type: 'first-open-elapsed' })
    expect(still.state.phase).toBe('open')
    expect(names(still.effects)).not.toContain('shut-window')
    expect(names(still.effects)).not.toContain('start-close-fallback')

    const closing = step(still.state, { type: 'view', view: view() })
    expect(closing.state.phase).toBe('closing')
    expect(names(closing.effects)).toContain('start-close-fallback')
    expect(names(closing.effects)).not.toContain('shut-window')

    const shut = step(closing.state, { type: 'exit-done' })
    expect(shut.state.phase).toBe('shut')
    expect(names(shut.effects)).toContain('shut-window')
    expect(shut.state.cueOpenId).toBeNull()
  })

  it('aborts a close when the pointer comes back or a new cue arrives, and never shrinks the window', () => {
    const closing = step(openOnCue(), { type: 'view', view: view() })
    expect(closing.state.phase).toBe('closing')

    const back = step(closing.state, { type: 'pointer-enter' })
    expect(back.state.phase).toBe('opening')
    expect(names(back.effects)).not.toContain('shut-window')
    expect(names(back.effects)).toContain('cancel-close-fallback')
    const ignored = step(back.state, { type: 'exit-done' })
    expect(ignored.state.phase).toBe('opening')
    expect(names(ignored.effects)).not.toContain('shut-window')

    const again = step(openOnCue(), { type: 'view', view: view() })
    const next = step(again.state, { type: 'view', view: withCue('cue-2') })
    expect(next.state.phase).toBe('opening')
    expect(next.state.cueOpenId).toBe('cue-2')
    expect(names(next.effects)).not.toContain('shut-window')

    const focused = step(again.state, { type: 'focus-in' })
    expect(focused.state.phase).toBe('opening')
    expect(names(focused.effects)).not.toContain('shut-window')
  })

  it('stays open when the first-open timer ends under the pointer or keyboard focus', () => {
    let state = step(initialCoachEdgeMachine(), { type: 'view', view: view({ listening: false }) }).state
    state = step(state, { type: 'enter-done' }).state
    const hovered = step(step(state, { type: 'pointer-enter' }).state, { type: 'first-open-elapsed' })
    expect(hovered.state.phase).toBe('open')
    expect(hovered.state.hovered).toBe(true)
    expect(names(hovered.effects)).not.toContain('start-close-fallback')
    expect(names(hovered.effects)).not.toContain('shut-window')

    const focused = step(step(state, { type: 'focus-in' }).state, { type: 'first-open-elapsed' })
    expect(focused.state.phase).toBe('open')
    expect(focused.state.focused).toBe(true)
    expect(names(focused.effects)).not.toContain('shut-window')
  })

  it('opens for a pre-call brief and glides shut when that brief closes', () => {
    const brief = view({
      listening: false,
      stopping: false,
      brief: { shown: true, loading: false, result: null }
    })
    const opened = step(initialCoachEdgeMachine(), { type: 'view', view: brief })
    expect(opened.state.phase).toBe('opening')
    expect(names(opened.effects)).toContain('open-window')
    let state = step(opened.state, { type: 'enter-done' }).state
    state = step(state, { type: 'first-open-elapsed' }).state
    expect(state.phase).toBe('open')

    const closing = step(state, {
      type: 'view',
      view: view({ listening: false, brief: { shown: false, loading: false, result: null } })
    })
    expect(closing.state.phase).toBe('closing')
    expect(names(closing.effects)).not.toContain('shut-window')
    const shut = step(closing.state, { type: 'exit-done' })
    expect(shut.state.phase).toBe('shut')
    expect(names(shut.effects)).toContain('shut-window')
  })

  it('keeps a live consent question open after the pointer leaves', () => {
    let state = step(initialCoachEdgeMachine(), {
      type: 'view',
      view: view({ consentNeeded: true, listening: true, stopping: false })
    }).state
    state = step(state, { type: 'enter-done' }).state
    state = step(state, { type: 'first-open-elapsed' }).state
    state = step(state, { type: 'pointer-enter' }).state
    const left = step(state, { type: 'pointer-leave' })
    expect(left.state.phase).toBe('open')
    expect(left.state.hovered).toBe(false)
    expect(names(left.effects)).not.toContain('start-close-fallback')
    expect(names(left.effects)).not.toContain('shut-window')
    const elapsed = step(left.state, { type: 'grace-elapsed' })
    expect(elapsed.state.phase).toBe('open')
    expect(names(elapsed.effects)).not.toContain('shut-window')
  })

  it('holds a visible cue on pointer or focus, and releases only when both are gone or the cue clears', () => {
    const entered = step(openOnCue(), { type: 'pointer-enter' })
    expect(names(entered.effects)).toContain('hold-on')
    const also = step(entered.state, { type: 'focus-in' })
    expect(names(also.effects)).not.toContain('hold-on')
    const left = step(also.state, { type: 'pointer-leave' })
    expect(names(left.effects)).not.toContain('hold-off')
    expect(left.state.phase).toBe('open')
    const blurred = step(left.state, { type: 'focus-out' })
    expect(names(blurred.effects)).toContain('hold-off')
    expect(blurred.state.phase).toBe('open')

    const focused = step(openOnCue(), { type: 'focus-in' })
    expect(names(focused.effects)).toContain('hold-on')
    const clear = step(focused.state, { type: 'view', view: view() })
    expect(names(clear.effects)).toContain('hold-off')
    expect(clear.state.phase).toBe('open')

    const hovering = step(openOnCue(), { type: 'pointer-enter' })
    const released = step(hovering.state, { type: 'pointer-leave' })
    expect(names(released.effects)).toContain('hold-off')
    expect(released.state.phase).toBe('open')
    const closing = step(released.state, { type: 'view', view: view() })
    expect(closing.state.phase).toBe('closing')
    expect(names(closing.effects)).not.toContain('hold-off')
  })

  it('keeps enter and exit phases under reduced motion and ignores a repeated flag', () => {
    const flagged = step(initialCoachEdgeMachine(), { type: 'reduced-motion', value: true })
    expect(flagged.state.reducedMotion).toBe(true)
    expect(flagged.state.phase).toBe('shut')
    expect(flagged.effects).toEqual([])
    expect(step(flagged.state, { type: 'reduced-motion', value: true }).effects).toEqual([])

    let state = step(flagged.state, { type: 'view', view: withCue('cue-1') }).state
    expect(state.phase).toBe('opening')
    state = step(state, { type: 'enter-done' }).state
    expect(state.phase).toBe('open')
    state = step(state, { type: 'first-open-elapsed' }).state
    state = step(state, { type: 'view', view: view() }).state
    expect(state.phase).toBe('closing')
    expect(state.reducedMotion).toBe(true)
    const shut = step(state, { type: 'exit-done' })
    expect(shut.state.phase).toBe('shut')
    expect(names(shut.effects)).toContain('shut-window')
    expect(COACH_EDGE_CLOSE_FALLBACK_MS).toBe(280)
    expect(COACH_EDGE_ENTER_FALLBACK_MS).toBeGreaterThanOrEqual(300)
  })

  it('does not slam shut on pointer leave, and a cue under an off status does not pop the window', () => {
    let state = step(initialCoachEdgeMachine(), { type: 'view', view: view({ listening: false }) }).state
    state = step(state, { type: 'enter-done' }).state
    state = step(state, { type: 'pointer-enter' }).state
    state = step(state, { type: 'first-open-elapsed' }).state
    const left = step(state, { type: 'pointer-leave' })
    expect(left.state.phase).toBe('open')
    expect(left.state.graceActive).toBe(true)
    expect(names(left.effects)).toContain('start-grace')
    expect(names(left.effects)).not.toContain('shut-window')
    const closing = step(left.state, { type: 'grace-elapsed' })
    expect(closing.state.phase).toBe('closing')
    expect(names(closing.effects)).not.toContain('shut-window')

    const off = initialCoachState()
    off.status = 'off'
    const hidden = step(initialCoachEdgeMachine(), {
      type: 'view',
      view: view({ state: { ...off, arbiter: { ...off.arbiter, visible: cue('hidden') } } })
    })
    expect(hidden.state.phase).toBe('opening')
    const finished = step(step(hidden.state, { type: 'enter-done' }).state, { type: 'first-open-elapsed' })
    expect(finished.state.cueOpenId).toBeNull()
    expect(finished.state.phase).toBe('closing')
  })

  it('drops a disabled view straight to shut, and ignores enter or exit events in the wrong phase', () => {
    let state = openOnCue()
    const gone = step(state, { type: 'view', view: null })
    expect(gone.state.phase).toBe('shut')
    expect(names(gone.effects)).toContain('shut-window')
    expect(names(gone.effects)).not.toContain('start-close-fallback')

    state = openOnCue()
    expect(step(state, { type: 'exit-done' }).state.phase).toBe('open')
    expect(step(state, { type: 'enter-done' }).effects).toEqual([])
    const shutting = step(initialCoachEdgeMachine(), { type: 'enter-done' })
    expect(shutting.state.phase).toBe('shut')
    expect(shutting.effects).toEqual([])
  })

  it('does not lock open for consent while stopping, or for a brief during a live call', () => {
    const stopping = step(initialCoachEdgeMachine(), {
      type: 'view',
      view: view({ consentNeeded: true, listening: true, stopping: true })
    })
    let state = step(stopping.state, { type: 'enter-done' }).state
    const elapsed = step(state, { type: 'first-open-elapsed' })
    expect(elapsed.state.phase).toBe('closing')

    const during = step(initialCoachEdgeMachine(), {
      type: 'view',
      view: view({
        listening: true,
        brief: { shown: true, loading: false, result: null }
      })
    })
    state = step(during.state, { type: 'enter-done' }).state
    const after = step(state, { type: 'first-open-elapsed' })
    expect(after.state.phase).toBe('closing')
  })

  it('drops the first reveal when the live call ends, unless a cue, the pointer, or focus still holds it', () => {
    let state = step(initialCoachEdgeMachine(), { type: 'view', view: view({ listening: true }) }).state
    state = step(state, { type: 'enter-done' }).state
    expect(state.firstOpenActive).toBe(true)
    expect(state.phase).toBe('open')

    const ended = step(state, { type: 'view', view: view({ listening: false }) })
    expect(ended.state.firstOpenActive).toBe(false)
    expect(ended.state.phase).toBe('closing')
    expect(names(ended.effects)).toContain('cancel-first-open')
    expect(names(ended.effects)).toContain('start-close-fallback')
    expect(names(ended.effects)).not.toContain('shut-window')
    const shut = step(ended.state, { type: 'exit-done' })
    expect(shut.state.phase).toBe('shut')
    expect(names(shut.effects)).toContain('shut-window')

    const stopping = step(state, { type: 'view', view: view({ listening: true, stopping: true }) })
    expect(stopping.state.firstOpenActive).toBe(false)
    expect(stopping.state.phase).toBe('closing')
    expect(names(stopping.effects)).not.toContain('shut-window')

    const cued = step(state, { type: 'view', view: withCue('cue-1', { listening: false }) })
    expect(cued.state.firstOpenActive).toBe(false)
    expect(cued.state.phase).toBe('open')
    expect(cued.state.cueOpenId).toBe('cue-1')
    expect(names(cued.effects)).not.toContain('start-close-fallback')

    const hovered = step(step(state, { type: 'pointer-enter' }).state, {
      type: 'view',
      view: view({ listening: false })
    })
    expect(hovered.state.phase).toBe('open')
    expect(hovered.state.hovered).toBe(true)
    expect(hovered.state.firstOpenActive).toBe(false)

    const focused = step(step(state, { type: 'focus-in' }).state, {
      type: 'view',
      view: view({ listening: false })
    })
    expect(focused.state.phase).toBe('open')
    expect(focused.state.focused).toBe(true)
  })

  it('does not keep the grace hold after the call ends, and a pre-call open is not a call ending', () => {
    let state = step(initialCoachEdgeMachine(), { type: 'view', view: view({ listening: true }) }).state
    state = step(state, { type: 'enter-done' }).state
    state = step(state, { type: 'pointer-enter' }).state
    state = step(state, { type: 'first-open-elapsed' }).state
    const left = step(state, { type: 'pointer-leave' })
    expect(left.state.phase).toBe('open')
    expect(left.state.graceActive).toBe(true)
    const ended = step(left.state, { type: 'view', view: view({ listening: false }) })
    expect(ended.state.graceActive).toBe(false)
    expect(ended.state.phase).toBe('closing')
    expect(names(ended.effects)).toContain('cancel-grace')
    expect(names(ended.effects)).not.toContain('shut-window')

    let waiting = step(initialCoachEdgeMachine(), { type: 'view', view: view({ listening: false }) }).state
    waiting = step(waiting, { type: 'enter-done' }).state
    const still = step(waiting, { type: 'view', view: view({ listening: false }) })
    expect(still.state.firstOpenActive).toBe(true)
    expect(still.state.phase).toBe('open')
    expect(names(still.effects)).not.toContain('start-close-fallback')
  })

  it('reopens for consent being accepted, and a second cue does not restart the close', () => {
    let state = step(initialCoachEdgeMachine(), {
      type: 'view',
      view: view({ consentNeeded: true })
    }).state
    state = step(state, { type: 'enter-done' }).state
    const accepted = step(state, { type: 'view', view: view({ consentNeeded: false, listening: false }) })
    expect(accepted.state.firstOpenActive).toBe(true)
    expect(names(accepted.effects)).toContain('start-first-open')
    expect(accepted.state.phase).toBe('open')

    const swapped = step(openOnCue('cue-1'), { type: 'view', view: withCue('cue-2') })
    expect(swapped.state.phase).toBe('open')
    expect(swapped.state.cueOpenId).toBe('cue-2')
    expect(names(swapped.effects)).not.toContain('start-close-fallback')
    expect(names(swapped.effects)).not.toContain('shut-window')
  })

  it('unfolds when the user explicitly requests a Coach tool (prep or demo) after folding', () => {
    let state = step(initialCoachEdgeMachine(), {
      type: 'view',
      view: view({ listening: false, openTool: 'prep', openToolSeq: 1 })
    }).state
    state = step(state, { type: 'enter-done' }).state
    expect(state.phase).toBe('open')

    state = step(state, { type: 'fold' }).state
    state = step(state, { type: 'exit-done' }).state
    expect(state.phase).toBe('shut')
    expect(state.folded).toBe(true)

    // Same seq stays folded (passive re-publish must not pop back open)
    const passive = step(state, {
      type: 'view',
      view: view({ listening: false, openTool: 'prep', openToolSeq: 1 })
    })
    expect(passive.state.phase).toBe('shut')
    expect(passive.state.folded).toBe(true)

    // New explicit openToolSeq unfolds immediately
    const reopened = step(passive.state, {
      type: 'view',
      view: view({ listening: false, openTool: 'prep', openToolSeq: 2 })
    })
    expect(reopened.state.folded).toBe(false)
    expect(reopened.state.phase).toBe('opening')
    expect(names(reopened.effects)).toContain('open-window')
  })

  it('anchors the panel open across focus-out and pointer-leave while a local tool is active', () => {
    let state = step(initialCoachEdgeMachine(), { type: 'view', view: view({ listening: false }) }).state
    state = step(state, { type: 'enter-done' }).state
    state = step(state, { type: 'first-open-elapsed' }).state
    state = step(state, { type: 'tool-active', active: true }).state
    expect(state.localToolActive).toBe(true)
    expect(state.phase).toBe('opening')
    state = step(state, { type: 'enter-done' }).state

    // Clicking disabled Go blurs focus and moves pointer: panel stays anchored open without closing flash.
    const blurred = step(step(state, { type: 'focus-out' }).state, { type: 'pointer-leave' })
    expect(blurred.state.phase).toBe('open')
    expect(names(blurred.effects)).not.toContain('start-close-fallback')

    // Folding resets localToolActive and closes cleanly.
    const folded = step(blurred.state, { type: 'fold' })
    expect(folded.state.localToolActive).toBe(false)
    expect(folded.state.phase).toBe('closing')

    // Going live clears localToolActive too.
    const live = step(step(blurred.state, { type: 'tool-active', active: true }).state, {
      type: 'view',
      view: view({ listening: true })
    })
    expect(live.state.localToolActive).toBe(false)
  })

  it('unfolds and opens when an explicit overlay openRequestSeq arrives', () => {
    let state = step(initialCoachEdgeMachine(), { type: 'view', view: view({ listening: false }) }).state
    state = step(state, { type: 'fold' }).state
    state = step(state, { type: 'exit-done' }).state
    expect(state.phase).toBe('shut')

    const opened = step(state, {
      type: 'view',
      view: view({ listening: false, openRequestSeq: 1 })
    })
    expect(opened.state.folded).toBe(false)
    expect(opened.state.phase).toBe('opening')
    expect(opened.state.firstOpenActive).toBe(true)
    expect(names(opened.effects)).toContain('open-window')
  })

  it('stays open across pointer-leave, focus-out, and call end while locked, and unlocks or folds cleanly', () => {
    let state = step(initialCoachEdgeMachine(), { type: 'view', view: view({ listening: true }) }).state
    state = step(state, { type: 'enter-done' }).state
    state = step(state, { type: 'first-open-elapsed' }).state
    state = step(state, { type: 'pointer-enter' }).state
    state = step(state, { type: 'enter-done' }).state

    // Lock the panel open
    const locked = step(state, { type: 'toggle-lock' })
    expect(locked.state.locked).toBe(true)
    expect(locked.state.phase).toBe('open')

    // Leaving pointer, blurring focus, and ending the call must NOT close or start grace while locked
    const left = step(locked.state, { type: 'pointer-leave' })
    expect(left.state.phase).toBe('open')
    expect(left.state.graceActive).toBe(false)
    expect(names(left.effects)).not.toContain('start-grace')
    expect(names(left.effects)).not.toContain('start-close-fallback')

    const blurred = step(left.state, { type: 'focus-out' })
    expect(blurred.state.phase).toBe('open')
    expect(names(blurred.effects)).not.toContain('start-close-fallback')

    const callEnded = step(blurred.state, { type: 'view', view: view({ listening: false }) })
    expect(callEnded.state.phase).toBe('open')
    expect(callEnded.state.locked).toBe(true)
    expect(names(callEnded.effects)).not.toContain('start-close-fallback')

    // Unlocking when not hovered or focused glides shut cleanly
    const unlocked = step(callEnded.state, { type: 'toggle-lock' })
    expect(unlocked.state.locked).toBe(false)
    expect(unlocked.state.phase).toBe('closing')
    expect(names(unlocked.effects)).toContain('start-close-fallback')

    // Folding while locked resets locked to false and closes
    const relocked = step(unlocked.state, { type: 'toggle-lock' })
    expect(relocked.state.locked).toBe(true)
    expect(relocked.state.phase).toBe('opening')
    const folded = step(relocked.state, { type: 'fold' })
    expect(folded.state.locked).toBe(false)
    expect(folded.state.folded).toBe(true)
    expect(folded.state.phase).toBe('closing')

    // Disabling the view while locked resets locked to false and forces shut
    const disabled = step(relocked.state, { type: 'view', view: null })
    expect(disabled.state.locked).toBe(false)
    expect(disabled.state.phase).toBe('shut')

    // Locking during the opening phase preserves locked across enter-done and first-open-elapsed
    const entering = step(initialCoachEdgeMachine(), { type: 'view', view: view({ listening: true }) }).state
    expect(entering.phase).toBe('opening')
    const lockedEntering = step(entering, { type: 'toggle-lock' }).state
    expect(lockedEntering.locked).toBe(true)
    expect(lockedEntering.phase).toBe('opening')
    const entered = step(lockedEntering, { type: 'enter-done' }).state
    const afterFirstOpen = step(entered, { type: 'first-open-elapsed' }).state
    expect(afterFirstOpen.phase).toBe('open')
    expect(afterFirstOpen.locked).toBe(true)
  })

  it('keeps Coach open across pointer-leave and focus-out after explicit-open click or top-bar openRequestSeq', () => {
    const initial = step(initialCoachEdgeMachine(), { type: 'view', view: view({ listening: false }) }).state
    const entered = step(initial, { type: 'enter-done' }).state
    const clicked = step(entered, { type: 'explicit-open' })
    expect(clicked.state.locked).toBe(true)
    expect(clicked.state.phase).toBe('open')

    const afterLeave = step(step(clicked.state, { type: 'pointer-leave' }).state, { type: 'focus-out' })
    expect(afterLeave.state.phase).toBe('open')
    expect(names(afterLeave.effects)).not.toContain('start-grace')
    expect(names(afterLeave.effects)).not.toContain('start-close-fallback')

    const folded = step(afterLeave.state, { type: 'fold' })
    expect(folded.state.locked).toBe(false)
    expect(folded.state.phase).toBe('closing')

    const topBarOpened = step(step(folded.state, { type: 'exit-done' }).state, {
      type: 'view',
      view: view({ listening: false, openRequestSeq: 2 })
    })
    expect(topBarOpened.state.locked).toBe(true)
    expect(topBarOpened.state.phase).toBe('opening')
    const afterTimer = step(step(topBarOpened.state, { type: 'enter-done' }).state, { type: 'first-open-elapsed' })
    expect(afterTimer.state.phase).toBe('open')
  })

  it('unfolds automatically when a new live call starts manually after being folded while idle', () => {
    let state = step(initialCoachEdgeMachine(), { type: 'view', view: view({ listening: false }) }).state
    state = step(state, { type: 'enter-done' }).state
    state = step(state, { type: 'fold' }).state
    state = step(state, { type: 'exit-done' }).state
    expect(state.phase).toBe('shut')
    expect(state.folded).toBe(true)

    const liveConsent = step(state, {
      type: 'view',
      view: view({ listening: true, consentNeeded: true })
    })
    expect(liveConsent.state.folded).toBe(false)
    expect(liveConsent.state.phase).toBe('opening')
    expect(names(liveConsent.effects)).toContain('open-window')
  })
})
