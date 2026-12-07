import { describe, expect, it } from 'vitest'
import {
  activityPillView,
  dismissTerminal,
  isPillDismissed,
  reconcileDismissal,
  type ActivityInputs,
  type PillDismissal
} from './activity-pill-model'

const NOW = 1_000_000

/** Mirrors how ActivityPill drives the dismissal: reconcile on each view, hide after the hold. */
function pill() {
  let dismissed: PillDismissal = null
  return {
    show(inputs: Omit<ActivityInputs, 'now'>): boolean {
      const view = activityPillView({ ...inputs, now: NOW })
      dismissed = reconcileDismissal(dismissed, view)
      return view !== null && !isPillDismissed(dismissed, view)
    },
    occurrence(inputs: Omit<ActivityInputs, 'now'>): string | undefined {
      return activityPillView({ ...inputs, now: NOW })?.occurrence
    },
    holdElapses(inputs: Omit<ActivityInputs, 'now'>): void {
      const view = activityPillView({ ...inputs, now: NOW })
      if (view && view.holdMs !== null) dismissed = dismissTerminal(view)
    }
  }
}

const dictation = (state: 'listening' | 'done' | 'failed', message?: string, revision?: number) => ({
  dictation: { state, enabled: true, message, revision }
})
const conversation = (active: boolean) => ({
  conversation: {
    state: active ? ('listening' as const) : ('ended' as const),
    active,
    stopAvailable: active,
    idleExpiresAt: null,
    maxExpiresAt: null,
    message: active ? null : 'Conversation ended.',
    enabled: true
  }
})

describe('activity pill dismissal belongs to one occurrence', () => {
  it('shows Inserted again on a second dictation after the first one timed out', () => {
    const p = pill()
    expect(p.show(dictation('done'))).toBe(true)
    p.holdElapses(dictation('done'))
    expect(p.show(dictation('done'))).toBe(false)
    expect(p.show(dictation('listening'))).toBe(true)
    expect(p.show(dictation('done'))).toBe(true)
  })

  it('shows a second dictation failure, the only explanation the person gets', () => {
    const p = pill()
    expect(p.show(dictation('failed', 'No microphone.'))).toBe(true)
    p.holdElapses(dictation('failed', 'No microphone.'))
    expect(p.show(dictation('failed', 'No microphone.'))).toBe(false)
    expect(p.show(dictation('listening'))).toBe(true)
    expect(p.show(dictation('failed', 'No microphone.'))).toBe(true)
  })

  it('shows a failed flash again when main re-sends the same terminal state with a new revision', () => {
    const p = pill()
    expect(p.show(dictation('failed', 'Held.', 4))).toBe(true)
    p.holdElapses(dictation('failed', 'Held.', 4))
    expect(p.show(dictation('failed', 'Held.', 5))).toBe(true)
    expect(p.occurrence(dictation('failed', 'Held.', 5))).not.toBe(p.occurrence(dictation('failed', 'Held.', 4)))
  })

  it('keeps a same-revision re-render dismissed', () => {
    const p = pill()
    expect(p.show(dictation('failed', 'Held.', 4))).toBe(true)
    p.holdElapses(dictation('failed', 'Held.', 4))
    expect(p.show(dictation('failed', 'Held.', 4))).toBe(false)
    expect(p.show(dictation('failed', 'Held.', 4))).toBe(false)
  })

  it('still shows done after listening when revisions advance', () => {
    const p = pill()
    expect(p.show(dictation('done', undefined, 1))).toBe(true)
    p.holdElapses(dictation('done', undefined, 1))
    expect(p.show(dictation('listening', undefined, 2))).toBe(true)
    expect(p.show(dictation('done', undefined, 3))).toBe(true)
  })

  it('shows a second conversation:ended', () => {
    const p = pill()
    expect(p.show(conversation(false))).toBe(true)
    p.holdElapses(conversation(false))
    expect(p.show(conversation(false))).toBe(false)
    expect(p.show(conversation(true))).toBe(true)
    expect(p.show(conversation(false))).toBe(true)
  })
})
