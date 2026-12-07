import { afterEach, describe, expect, it, vi } from 'vitest'
import { MUTE_GRACE_MS, watchTrackMute } from './track-mute-watch'

interface FakeTrack {
  muted: boolean
  onmute: (() => void) | null
  onunmute: (() => void) | null
}

const fakeTrack = (): FakeTrack => ({ muted: false, onmute: null, onunmute: null })

afterEach(() => {
  vi.useRealTimers()
})

describe('watchTrackMute', () => {
  it('waits the grace period and fires once if the track is still muted', () => {
    vi.useFakeTimers()
    const track = fakeTrack()
    const onStillMuted = vi.fn()
    watchTrackMute(track as unknown as MediaStreamTrack, onStillMuted)

    track.muted = true
    track.onmute?.()
    vi.advanceTimersByTime(MUTE_GRACE_MS - 1)
    expect(onStillMuted).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(onStillMuted).toHaveBeenCalledTimes(1)
  })

  it('does nothing when the track unmutes inside the grace period', () => {
    vi.useFakeTimers()
    const track = fakeTrack()
    const onStillMuted = vi.fn()
    watchTrackMute(track as unknown as MediaStreamTrack, onStillMuted)

    track.muted = true
    track.onmute?.()
    vi.advanceTimersByTime(400)
    track.muted = false
    track.onunmute?.()
    vi.advanceTimersByTime(2_000)
    expect(onStillMuted).not.toHaveBeenCalled()
  })

  it('does nothing when the flag already cleared even if no unmute event arrived', () => {
    vi.useFakeTimers()
    const track = fakeTrack()
    const onStillMuted = vi.fn()
    watchTrackMute(track as unknown as MediaStreamTrack, onStillMuted)
    track.muted = true
    track.onmute?.()
    track.muted = false
    vi.advanceTimersByTime(MUTE_GRACE_MS)
    expect(onStillMuted).not.toHaveBeenCalled()
  })

  it('stops watching after dispose', () => {
    vi.useFakeTimers()
    const track = fakeTrack()
    const onStillMuted = vi.fn()
    const dispose = watchTrackMute(track as unknown as MediaStreamTrack, onStillMuted)
    track.muted = true
    track.onmute?.()
    dispose()
    vi.advanceTimersByTime(MUTE_GRACE_MS * 2)
    expect(onStillMuted).not.toHaveBeenCalled()
    expect(track.onmute).toBeNull()
  })
})
