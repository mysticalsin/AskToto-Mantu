import { describe, expect, it } from 'vitest'
import type { ChordWatcherEvent } from '../../voice/chord-watcher'
import { adaptChordEvent } from './dictation-gesture'

const armed: ChordWatcherEvent = { type: 'armed' }
const released: ChordWatcherEvent = { type: 'released', reason: 'release' }
const capped: ChordWatcherEvent = { type: 'released', reason: 'cap' }
const aborted: ChordWatcherEvent = { type: 'aborted', reason: 'other-input' }
const latched: ChordWatcherEvent = { type: 'latched' }
const revoked: ChordWatcherEvent = { type: 'revoked', cause: 'lock' }

describe('adaptChordEvent', () => {
  it('hold mode passes every verdict through unchanged', () => {
    for (const event of [armed, released, capped, aborted, latched, revoked])
      for (const active of [false, true]) expect(adaptChordEvent('hold', active, event)).toBe(event)
  })

  it('toggle mode: the first press starts a hands-free dictation, the next press ends it', () => {
    expect(adaptChordEvent('toggle', false, armed)).toEqual({ type: 'latched' })
    expect(adaptChordEvent('toggle', true, armed)).toEqual({ type: 'latch-ended', reason: 'press' })
  })

  it('toggle mode: the key-up that follows a press is not the end', () => {
    expect(adaptChordEvent('toggle', true, released)).toBeNull()
  })

  it('toggle mode: the cap still ends a dictation, and every cancellation still cancels', () => {
    expect(adaptChordEvent('toggle', true, capped)).toEqual({ type: 'latch-ended', reason: 'cap' })
    expect(adaptChordEvent('toggle', true, aborted)).toBe(aborted)
    expect(adaptChordEvent('toggle', true, revoked)).toBe(revoked)
    expect(adaptChordEvent('toggle', false, latched)).toBe(latched)
  })
})
