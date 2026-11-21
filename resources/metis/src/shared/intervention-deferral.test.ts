import { describe, expect, it } from 'vitest'
import { QUIET_MODE_OPTIONS, type QuietMode } from './quiet-mode-settings'
import { quietCardSignals, type QuietPolicyInput } from '../main/quiet-policy'
import {
  DEFERRAL_STATES,
  deferralOwed,
  initialDeferral,
  stepDeferral,
  type DeferralEvent,
  type DeferralState,
  type DeferralStateName,
  type DeferredTrigger
} from './intervention-deferral'

/**
 * The deferred automatic card is a state machine. These tests pin the table: a queued card survives
 * listening stopping, is released when quiet ends, and is never shown while the screen is shared.
 */

const question = (id: string): DeferredTrigger => ({
  id,
  prompt: '',
  transcript: `THEM: question ${id}`,
  kind: 'question'
})

function at(name: DeferralStateName, over: Partial<DeferralState> = {}): DeferralState {
  return {
    name,
    screenSharing: false,
    quiet: name === 'deferred',
    listening: true,
    trigger: name === 'deferred' || name === 'released' ? question('held') : null,
    ...over
  }
}

const events: DeferralEvent[] = [
  { type: 'quiet-start', screenSharing: false },
  { type: 'quiet-start', screenSharing: true },
  { type: 'quiet-end', screenSharing: false },
  { type: 'quiet-end', screenSharing: true },
  { type: 'listening-stop' },
  { type: 'budget-exhausted' },
  { type: 'trigger', trigger: question('new'), budgetOk: true, quiet: true, screenSharing: false },
  { type: 'trigger', trigger: question('new'), budgetOk: true, quiet: false, screenSharing: false },
  { type: 'trigger', trigger: question('new'), budgetOk: true, quiet: false, screenSharing: true },
  { type: 'trigger', trigger: question('new'), budgetOk: false, quiet: false, screenSharing: false },
  { type: 'session-end' }
]

describe('intervention deferral table', () => {
  it('names every state and answers every state and event pair', () => {
    expect(DEFERRAL_STATES).toEqual(['idle', 'deferred', 'released', 'shown', 'dropped-by-budget'])
    for (const name of DEFERRAL_STATES) {
      for (const event of events) {
        const next = stepDeferral(at(name), event)
        expect(DEFERRAL_STATES).toContain(next.state.name)
        if (next.state.screenSharing) expect(next.state.name).not.toBe('shown')
        if (next.admit === 'run') {
          expect(next.state.screenSharing).toBe(false)
          expect(next.state.name === 'released' || next.state.name === 'shown').toBe(true)
        }
      }
    }
  })

  it('queues a trigger while quiet and shows it immediately when quiet is off', () => {
    const held = stepDeferral(initialDeferral(), {
      type: 'trigger',
      trigger: question('budget'),
      budgetOk: true,
      quiet: true,
      screenSharing: false
    })
    expect(held.state.name).toBe('deferred')
    expect(held.admit).toBe('defer')
    expect(held.state.trigger).toEqual(question('budget'))

    const live = stepDeferral(initialDeferral(), {
      type: 'trigger',
      trigger: question('budget'),
      budgetOk: true,
      quiet: false,
      screenSharing: false
    })
    expect(live.state.name).toBe('shown')
    expect(live.admit).toBe('run')
    expect(live.state.screenSharing).toBe(false)
  })

  it('drops a trigger the budget refuses and does not queue it', () => {
    const refused = stepDeferral(initialDeferral(), {
      type: 'trigger',
      trigger: question('extra'),
      budgetOk: false,
      quiet: false,
      screenSharing: false
    })
    expect(refused.state.name).toBe('dropped-by-budget')
    expect(refused.admit).toBe('drop')
    expect(refused.state.trigger).toBeNull()
    expect(stepDeferral(initialDeferral(), { type: 'budget-exhausted' }).state.name).toBe('dropped-by-budget')
  })

  it('keeps a deferred card when listening stops, and does not let a later budget refusal erase it', () => {
    const deferred = stepDeferral(initialDeferral(), {
      type: 'trigger',
      trigger: question('budget'),
      budgetOk: true,
      quiet: true,
      screenSharing: false
    }).state
    const stopped = stepDeferral(deferred, { type: 'listening-stop' })
    expect(stopped.state.name).toBe('deferred')
    expect(stopped.state.listening).toBe(false)
    expect(stopped.state.trigger).toEqual(question('budget'))
    const stillHeld = stepDeferral(stopped.state, { type: 'budget-exhausted' })
    expect(stillHeld.state.name).toBe('deferred')
    expect(stillHeld.state.trigger).toEqual(question('budget'))
  })

  it('releases the queued card when quiet ends and the screen is not shared', () => {
    const deferred = at('deferred', { trigger: question('budget'), listening: false })
    const released = stepDeferral(deferred, { type: 'quiet-end', screenSharing: false })
    expect(released.state.name).toBe('released')
    expect(released.admit).toBe('run')
    expect(released.state.trigger).toEqual(question('budget'))
    const shown = stepDeferral(released.state, {
      type: 'trigger',
      trigger: question('budget'),
      budgetOk: true,
      quiet: false,
      screenSharing: false
    })
    expect(shown.state.name).toBe('shown')
    expect(shown.admit).toBe('run')
    expect(shown.state.trigger).toEqual(question('budget'))
  })

  it('session end does not show a card that was already shown', () => {
    const shown = { ...at('shown'), trigger: question('budget'), screenSharing: true }
    const ended = stepDeferral(shown, { type: 'session-end' })
    expect(ended.state.name).not.toBe('released')
    expect(ended.state.name).not.toBe('shown')
    expect(ended.state.trigger).toBeNull()
    expect(ended.admit).not.toBe('run')
  })

  it('session end releases a deferred question while sharing is known, then forgets the transcript', () => {
    const held = stepDeferral(initialDeferral(), {
      type: 'trigger',
      trigger: question('budget'),
      budgetOk: true,
      quiet: true,
      screenSharing: true
    }).state
    const ended = stepDeferral(held, { type: 'session-end' } as DeferralEvent)
    expect(ended.state.screenSharing).toBe(false)
    expect(ended.state.name).toBe('released')
    expect(ended.admit).toBe('run')
    expect(ended.state.trigger).toBeNull()
    const again = stepDeferral(ended.state, { type: 'quiet-start', screenSharing: true })
    const replay = stepDeferral(again.state, { type: 'quiet-end', screenSharing: false })
    expect(replay.state.trigger).toBeNull()
    expect(replay.admit).not.toBe('run')
  })

  it('quiet-end while sharing returns a released question to deferred', () => {
    const released = at('released', { trigger: question('budget'), screenSharing: false })
    const back = stepDeferral(released, { type: 'quiet-end', screenSharing: true })
    expect(back.state.name).toBe('deferred')
    expect(back.state.screenSharing).toBe(true)
    expect(back.admit).not.toBe('run')
    expect(back.state.trigger).toEqual(question('budget'))
  })

  it('never shows a card while the screen is shared', () => {
    const deferred = at('deferred', { trigger: question('budget') })
    const stillHeld = stepDeferral(deferred, { type: 'quiet-end', screenSharing: true })
    expect(stillHeld.state.name).not.toBe('shown')
    expect(stillHeld.state.name).not.toBe('released')
    expect(stillHeld.admit).not.toBe('run')
    expect(stillHeld.state.trigger).toEqual(question('budget'))

    const duringShare = stepDeferral(initialDeferral(), {
      type: 'trigger',
      trigger: question('budget'),
      budgetOk: true,
      quiet: false,
      screenSharing: true
    })
    expect(duringShare.state.name).toBe('deferred')
    expect(duringShare.admit).toBe('defer')
    expect(duringShare.state.screenSharing).toBe(true)

    const released = at('released', { trigger: question('budget') })
    const reshared = stepDeferral(released, { type: 'quiet-start', screenSharing: true })
    expect(reshared.state.name).toBe('deferred')
    expect(reshared.admit).not.toBe('run')
    expect(reshared.state.trigger).toEqual(question('budget'))
  })

  it('owes the replay after listening has stopped, and refuses it while a share is on', () => {
    expect(deferralOwed({ listening: false, screenSharing: false, deferred: true })).toBe(true)
    expect(deferralOwed({ listening: true, screenSharing: false, deferred: true })).toBe(true)
    expect(deferralOwed({ listening: false, screenSharing: true, deferred: true })).toBe(false)
    expect(deferralOwed({ listening: false, screenSharing: false, deferred: false })).toBe(false)
  })
})

describe('intervention deferral property', () => {
  function random(seed: number): () => number {
    let state = seed >>> 0
    return () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      return state / 4294967296
    }
  }

  function randomEvent(draw: () => number): DeferralEvent {
    const roll = Math.floor(draw() * events.length)
    const event = events[roll]
    if (event.type !== 'trigger') return event
    return { ...event, trigger: question(`q${Math.floor(draw() * 5)}`) }
  }

  it('never loses a deferred card and never shows one during a share', () => {
    const draw = random(0x5eed)
    for (let sequence = 0; sequence < 80; sequence += 1) {
      let state = initialDeferral()
      for (let step = 0; step < 24; step += 1) {
        const before = state
        const event = randomEvent(draw)
        const next = stepDeferral(state, event)
        state = next.state
        if (state.screenSharing) {
          expect(state.name).not.toBe('shown')
          expect(next.admit).not.toBe('run')
        }
        if (event.type === 'session-end') {
          expect(state.screenSharing).toBe(false)
          expect(state.trigger).toBeNull()
        }
        if (before.name === 'deferred' && before.trigger) {
          const keeps =
            event.type === 'listening-stop' ||
            event.type === 'budget-exhausted' ||
            event.type === 'quiet-start' ||
            (event.type === 'quiet-end' && event.screenSharing) ||
            (event.type === 'trigger' && !event.budgetOk)
          if (keeps) {
            expect(state.trigger?.id).toBe(before.trigger.id)
            expect(state.name === 'deferred' || state.name === 'released').toBe(true)
          }
          if (event.type === 'quiet-end' && !event.screenSharing) {
            expect(state.name).toBe('released')
            expect(state.trigger?.id).toBe(before.trigger.id)
            expect(next.admit).toBe('run')
          }
        }
      }
    }
  })

  it('releases an answer card only for a question, across quiet-mode toggles', () => {
    const kinds = ['question', 'objection'] as const
    const shareOff = { available: true, state: 'not-sharing' } as const
    const shareOn = { available: true, state: 'sharing' } as const
    const focus = { voice: 'unknown', text: 'unknown' } as const
    const scene = (quietMode: QuietMode, inCall: boolean, sharing: boolean): QuietPolicyInput => ({
      quietMode,
      inCall,
      screenShare: sharing ? shareOn : shareOff,
      focus
    })
    const withKind = (kind: (typeof kinds)[number]): DeferredTrigger =>
      ({ id: kind, prompt: '', transcript: 'held', kind }) as DeferredTrigger

    for (const kind of kinds) {
      for (const startMode of QUIET_MODE_OPTIONS) {
        for (const endMode of QUIET_MODE_OPTIONS) {
          for (const inCall of [false, true]) {
            for (const sharing of [false, true]) {
              for (const listening of [false, true]) {
                const open = quietCardSignals(scene(startMode, inCall, sharing))
                let step = stepDeferral(initialDeferral(), {
                  type: 'trigger',
                  trigger: withKind(kind),
                  budgetOk: true,
                  quiet: open.quiet,
                  screenSharing: open.screenSharing
                })
                if (open.screenSharing) expect(step.state.name).not.toBe('shown')
                if (kind !== 'question') expect(step.admit).not.toBe('run')
                if (!listening) step = stepDeferral(step.state, { type: 'listening-stop' })
                const close = quietCardSignals(scene(endMode, false, false))
                step = stepDeferral(
                  step.state,
                  close.quiet
                    ? { type: 'quiet-start', screenSharing: close.screenSharing }
                    : { type: 'quiet-end', screenSharing: close.screenSharing }
                )
                const answerCard =
                  step.admit === 'run' && (step.state.name === 'released' || step.state.name === 'shown')
                const expectCard = kind === 'question' && !close.quiet && !close.screenSharing
                expect(
                  answerCard,
                  `${kind} ${startMode}->${endMode} call=${inCall} share=${sharing} listen=${listening}`
                ).toBe(expectCard)
                if (answerCard) expect(step.state.screenSharing).toBe(false)
              }
            }
          }
        }
      }
    }
  })
})
