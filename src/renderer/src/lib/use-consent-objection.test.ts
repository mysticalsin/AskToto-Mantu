import { describe, expect, it, vi } from 'vitest'

// No DOM here: the hook runs on the smallest stand-ins a hooks host owes it.
const state = vi.hoisted(() => ({ held: 0 }))
vi.mock('react', () => ({
  useState: () => [state.held, (next: number) => void (state.held = next)],
  useCallback: (fn: unknown) => fn,
  useEffect: () => undefined
}))

import { useConsentObjection } from './use-consent-objection'

function host(stopped: boolean) {
  const discardDraftTranscript = vi.fn(async () => ({ ok: true }))
  vi.stubGlobal('window', { toto: { discardDraftTranscript } })
  const discardedRef = { current: null as string | null }
  const deps = {
    listening: true,
    lines: [],
    stopListening: (done: () => void) => done(),
    meetingStartRef: { current: 100 },
    discardedRef,
    firedRef: { current: false },
    stopped,
    setStopped: vi.fn(),
    onStopping: vi.fn(),
    onStopped: vi.fn(),
    onKeep: vi.fn()
  }
  return { deps, discardedRef, discardDraftTranscript }
}

describe('a recording stopped by an objection', () => {
  it('is never saved again once the chat reply or the button deleted it', () => {
    state.held = 0
    const h = host(false)
    useConsentObjection(h.deps).stopForObjection()
    expect(h.discardDraftTranscript).toHaveBeenCalledExactlyOnceWith(100)
    expect(h.discardedRef.current).toBe('100')
  })

  it('is deleted at the press, not when the transcription has caught up', () => {
    state.held = 0
    const h = host(false)
    const stopListening = vi.fn() // the drain has not ended yet
    useConsentObjection({ ...h.deps, stopListening }).stopForObjection()
    expect(h.discardDraftTranscript).toHaveBeenCalledExactlyOnceWith(100)
    expect(h.discardedRef.current).toBe('100')
    expect(stopListening).toHaveBeenCalledExactlyOnceWith(expect.any(Function), 'discard')
  })

  it('is never saved again after Delete recording', () => {
    state.held = 100
    const h = host(true)
    useConsentObjection(h.deps).objectionChoice?.onDelete()
    expect(h.discardDraftTranscript).toHaveBeenCalledExactlyOnceWith(100)
    expect(h.discardedRef.current).toBe('100')
  })
})
