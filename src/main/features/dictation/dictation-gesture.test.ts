import { describe, expect, it } from 'vitest'
import type { ChordWatcherEvent } from '../../voice/chord-watcher'
import {
  adaptChordEvent,
  createHoldDebounceGuard,
  DEFAULT_HOLD_DEBOUNCE_MS,
  isHoldSpaceLockGesture
} from './dictation-gesture'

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

describe('createHoldDebounceGuard (V8)', () => {
  it('absorbs accidental modifier micro-flicker releases shorter than 60ms', () => {
    const guard = createHoldDebounceGuard()
    expect(DEFAULT_HOLD_DEBOUNCE_MS).toBe(60)
    expect(guard.pending()).toBe(false)

    guard.onReleaseCandidate(1_000)
    expect(guard.pending()).toBe(true)
    expect(guard.shouldCommitRelease(1_045)).toBe(false)

    // Key bounces back down within 45ms -> absorbed as flicker
    expect(guard.onHoldResumed(1_045)).toBe(true)
    expect(guard.pending()).toBe(false)
    expect(guard.shouldCommitRelease(1_200)).toBe(false)
  })

  it('commits a real release once the debounce window elapses and ignores late resumes', () => {
    const guard = createHoldDebounceGuard(60)
    guard.onReleaseCandidate(2_000)
    // Repeated release jitter keeps original candidate timestamp
    guard.onReleaseCandidate(2_020)
    expect(guard.shouldCommitRelease(2_059)).toBe(false)
    expect(guard.shouldCommitRelease(2_060)).toBe(true)

    // Resuming after 60ms is not a micro-flicker
    expect(guard.onHoldResumed(2_065)).toBe(false)
    expect(guard.pending()).toBe(false)
  })

  it('reset clears pending candidate cleanly', () => {
    const guard = createHoldDebounceGuard(60)
    guard.onReleaseCandidate(5_000)
    expect(guard.pending()).toBe(true)
    guard.reset()
    expect(guard.pending()).toBe(false)
    expect(guard.shouldCommitRelease(5_500)).toBe(false)
  })
})

describe('isHoldSpaceLockGesture (V8)', () => {
  it('matches Hold + Spacebar across DOM names and native macOS/Windows keycodes', () => {
    for (const key of ['Space', ' ', 'spacebar', 49, 0x20]) {
      expect(isHoldSpaceLockGesture({ mode: 'hold', holding: true, key }), String(key)).toBe(true)
    }
  })

  it('rejects non-space keys, toggle mode, idle state, or already-latched turns', () => {
    expect(isHoldSpaceLockGesture({ mode: 'hold', holding: true, key: 'Escape' })).toBe(false)
    expect(isHoldSpaceLockGesture({ mode: 'hold', holding: true, key: 53 })).toBe(false)
    expect(isHoldSpaceLockGesture({ mode: 'toggle', holding: true, key: 'Space' })).toBe(false)
    expect(isHoldSpaceLockGesture({ mode: 'hold', holding: false, key: 'Space' })).toBe(false)
    expect(isHoldSpaceLockGesture({ mode: 'hold', holding: true, latched: true, key: 'Space' })).toBe(false)
  })
})
