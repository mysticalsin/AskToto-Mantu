import { describe, expect, it } from 'vitest'
import {
  idleMetisCommandSession,
  METIS_PILL_HI,
  METIS_PILL_LISTENING,
  reduceMetisCommandSession
} from './metis-command-session'

describe('command proposal session', () => {
  it('meeting audio cannot activate, propose, or execute', () => {
    const state = reduceMetisCommandSession(idleMetisCommandSession(), {
      type: 'transcript',
      text: 'Métis open notes',
      channel: 'meeting'
    })
    expect(state).toEqual(idleMetisCommandSession())
  })

  it('creates a proposal rather than pending executable work', () => {
    const state = reduceMetisCommandSession(idleMetisCommandSession(), {
      type: 'transcript',
      text: 'open notes',
      channel: 'command',
      sessionId: 'session-1',
      utteranceRevision: 1,
      now: 100
    })
    expect(state.proposal?.request.id).toBe('desktop.open_notes')
    expect(state.phase).toBe('awaiting-confirmation')
    expect(state.proposal?.expiresAt).toBeGreaterThan(100)
    expect(state).not.toHaveProperty('pending')
  })

  it('never proposes a chained utterance: one utterance is one action (V03 grammar), not a guessed first step', () => {
    const state = reduceMetisCommandSession(idleMetisCommandSession(), {
      type: 'transcript',
      text: 'open notes then open Arc',
      channel: 'command'
    })
    expect(state.proposal).toBeUndefined()
  })

  it('revokes a proposal on cancel, stop, expiry, or a newer partial', () => {
    let state = reduceMetisCommandSession(idleMetisCommandSession(), {
      type: 'transcript',
      text: 'open notes',
      channel: 'command',
      sessionId: 'session-1',
      utteranceRevision: 1
    })
    const proposalId = state.proposal!.id
    state = reduceMetisCommandSession(state, { type: 'proposal_expired', proposalId })
    expect(state.proposal).toBeUndefined()
    expect(state.reason).toBe('proposal_expired')

    state = reduceMetisCommandSession(state, { type: 'transcript', text: 'open Arc', channel: 'command' })
    state = reduceMetisCommandSession(state, { type: 'cancel' })
    expect(state.proposal).toBeUndefined()
    expect(state.reason).toBe('cancelled')

    state = reduceMetisCommandSession(idleMetisCommandSession(), {
      type: 'transcript',
      text: 'open notes',
      channel: 'command'
    })
    state = reduceMetisCommandSession(state, { type: 'transcript', text: 'open Arc', channel: 'command' })
    expect(state.proposal?.request.id).toBe('desktop.open_arc')
    state = reduceMetisCommandSession(state, { type: 'stop' })
    expect(state.proposal).toBeUndefined()
  })

  it('a name by itself stays idle, and a command shows the listening pill', () => {
    const named = reduceMetisCommandSession(idleMetisCommandSession(), {
      type: 'transcript',
      text: 'Métis',
      channel: 'command'
    })
    expect(named).toEqual(idleMetisCommandSession())
    let state = reduceMetisCommandSession(idleMetisCommandSession(), {
      type: 'transcript',
      text: 'open notes',
      channel: 'command'
    })
    expect(state).toMatchObject({ active: true, pillCopy: METIS_PILL_HI, chime: 'single' })
    state = reduceMetisCommandSession(state, { type: 'tick_listening_copy' })
    expect(state.pillCopy).toBe(METIS_PILL_LISTENING)
  })

  it('ignores an end phrase while idle: no deactivating phase, no chime', () => {
    for (const text of ['thanks', 'thank you', 'that will be all']) {
      const state = reduceMetisCommandSession(idleMetisCommandSession(), {
        type: 'transcript',
        text,
        channel: 'command'
      })
      expect(state).toEqual(idleMetisCommandSession())
    }
  })

  it('chimes once when an active session ends; a repeated stop, cancel or end phrase stays silent', () => {
    const active = reduceMetisCommandSession(idleMetisCommandSession(), {
      type: 'transcript',
      text: 'open notes',
      channel: 'command'
    })
    expect(active.active).toBe(true)
    const ended = reduceMetisCommandSession(active, { type: 'transcript', text: 'thanks', channel: 'command' })
    expect(ended).toMatchObject({ phase: 'deactivating', chime: 'double' })
    for (const again of [
      reduceMetisCommandSession(ended, { type: 'stop' }),
      reduceMetisCommandSession(ended, { type: 'cancel' }),
      reduceMetisCommandSession(ended, { type: 'transcript', text: 'thank you', channel: 'command' })
    ]) {
      expect(again).toMatchObject({ phase: 'deactivating', chime: 'none' })
    }
    const stopped = reduceMetisCommandSession(active, { type: 'stop' })
    expect(stopped.chime).toBe('double')
    expect(reduceMetisCommandSession(stopped, { type: 'stop' }).chime).toBe('none')
  })
})
