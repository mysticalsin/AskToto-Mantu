import { afterEach, describe, expect, it, vi } from 'vitest'

/**
 * Windows capture with a mocked platform. navigator.platform is read when the module loads, so each
 * case stubs it and imports a fresh copy. No real device, display, or meeting audio is touched.
 */

function track(readyState: MediaStreamTrackState = 'live', kind = 'audio'): MediaStreamTrack & {
  applyConstraints: ReturnType<typeof vi.fn>
  stop: ReturnType<typeof vi.fn>
} {
  return {
    kind,
    readyState,
    muted: false,
    applyConstraints: vi.fn(async () => {}),
    stop: vi.fn(),
    getSettings: () => ({ sampleRate: 48000, channelCount: 2 })
  } as unknown as MediaStreamTrack & {
    applyConstraints: ReturnType<typeof vi.fn>
    stop: ReturnType<typeof vi.fn>
  }
}

function stream(...tracks: MediaStreamTrack[]): MediaStream {
  return {
    getTracks: () => tracks,
    getAudioTracks: () => tracks.filter((item) => item.kind === 'audio')
  } as unknown as MediaStream
}

function rejectsExactProcessing(audio: boolean | MediaTrackConstraints): boolean {
  return (
    typeof audio === 'object' &&
    (audio.channelCount === 1 || audio.echoCancellation === true || audio.noiseSuppression === true)
  )
}

function installWindow(): void {
  vi.stubGlobal('window', {
    toto: {
      onMeetingMicCaptureRevoked: () => () => {},
      meetingMicAdmission: vi.fn(async (startedAt: number) => ({
        captureId: '00000000-0000-4000-8000-000000000001',
        startedAt
      })),
      confirmMeetingMicCapture: vi.fn(async () => true),
      releaseMeetingMicCapture: vi.fn(async () => true)
    }
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

describe('Windows meeting microphone constraints', () => {
  it('opens the default mic when a stereo hands-free device rejects exact channelCount', async () => {
    const live = track()
    const getUserMedia = vi.fn(async (constraints: MediaStreamConstraints) => {
      const audio = constraints.audio
      if (audio && rejectsExactProcessing(audio)) throw new DOMException('stereo headset', 'OverconstrainedError')
      return stream(live)
    })
    vi.stubGlobal('navigator', {
      platform: 'Win32',
      mediaDevices: { getUserMedia, addEventListener: vi.fn(), removeEventListener: vi.fn() }
    })
    installWindow()
    vi.resetModules()
    const { acquireMic } = await import('./listen-audio-recovery')

    await expect(acquireMic('', 123)).resolves.toMatchObject({ track: live })

    expect(getUserMedia).toHaveBeenCalledTimes(1)
    expect(getUserMedia.mock.calls[0]?.[0]).toEqual({
      audio: {
        channelCount: { ideal: 1 },
        echoCancellation: { ideal: true },
        noiseSuppression: { ideal: true }
      }
    })
  })

  it('falls back when a chosen headset is unplugged without using exact constraints', async () => {
    const live = track()
    const getUserMedia = vi.fn(async (constraints: MediaStreamConstraints) => {
      const audio = constraints.audio
      if (!audio || rejectsExactProcessing(audio)) throw new DOMException('stereo headset', 'OverconstrainedError')
      if (typeof audio === 'object' && audio.deviceId) throw new DOMException('device gone', 'NotFoundError')
      return stream(live)
    })
    vi.stubGlobal('navigator', {
      platform: 'Win32',
      mediaDevices: { getUserMedia, addEventListener: vi.fn(), removeEventListener: vi.fn() }
    })
    installWindow()
    vi.resetModules()
    const { acquireMic } = await import('./listen-audio-recovery')

    const mic = await acquireMic('headset-a', 123)

    expect(mic.track).toBe(live)
    expect(getUserMedia).toHaveBeenCalledTimes(2)
    expect(getUserMedia.mock.calls[0]?.[0]).toMatchObject({
      audio: { deviceId: { exact: 'headset-a' }, channelCount: { ideal: 1 } }
    })
    expect(getUserMedia.mock.calls[1]?.[0]).toEqual({
      audio: {
        channelCount: { ideal: 1 },
        echoCancellation: { ideal: true },
        noiseSuppression: { ideal: true }
      }
    })
  })
})

describe('Windows loopback acquisition', () => {
  async function load(getDisplayMedia: ReturnType<typeof vi.fn>) {
    vi.stubGlobal('navigator', { platform: 'Win32', mediaDevices: { getDisplayMedia } })
    vi.resetModules()
    return import('./listen-audio-recovery')
  }

  it('keeps a live audio-only stream and does not grab a screen', async () => {
    const live = track()
    const granted = stream(live)
    const getDisplayMedia = vi.fn(async () => granted)
    const { acquireLoopback } = await load(getDisplayMedia)

    await expect(acquireLoopback()).resolves.toBe(granted)

    expect(getDisplayMedia).toHaveBeenCalledTimes(1)
    expect(getDisplayMedia.mock.calls[0]?.[0]).not.toHaveProperty('video')
    expect(live.stop).not.toHaveBeenCalled()
    expect(live.applyConstraints).toHaveBeenCalledOnce()
  })

  it('falls back to the video-bound form when audio-only resolves with no live audio', async () => {
    const dead = track('ended')
    const videoOnly = track('live', 'video')
    const empty = stream(dead, videoOnly)
    const live = track()
    const granted = stream(live)
    const getDisplayMedia = vi.fn().mockResolvedValueOnce(empty).mockResolvedValueOnce(granted)
    const { acquireLoopback } = await load(getDisplayMedia)

    await expect(acquireLoopback()).resolves.toBe(granted)

    expect(getDisplayMedia).toHaveBeenCalledTimes(2)
    expect(getDisplayMedia.mock.calls[0]?.[0]).not.toHaveProperty('video')
    expect(getDisplayMedia.mock.calls[1]?.[0]).toMatchObject({
      video: { frameRate: 1 },
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
    })
    expect(dead.stop).toHaveBeenCalledOnce()
    expect(videoOnly.stop).toHaveBeenCalledOnce()
    expect(live.stop).not.toHaveBeenCalled()
    expect(live.applyConstraints).toHaveBeenCalledOnce()
  })

  it('falls back when the audio-only stream has no tracks at all', async () => {
    const live = track()
    const granted = stream(live)
    const getDisplayMedia = vi.fn().mockResolvedValueOnce(stream()).mockResolvedValueOnce(granted)
    const { acquireLoopback } = await load(getDisplayMedia)

    await expect(acquireLoopback()).resolves.toBe(granted)
    expect(getDisplayMedia).toHaveBeenCalledTimes(2)
  })

  it('does not ask for a screen a second time when the video fallback also has no audio', async () => {
    const first = track('ended')
    const second = track('ended')
    const getDisplayMedia = vi
      .fn()
      .mockRejectedValueOnce(new DOMException('audio-only rejected', 'NotSupportedError'))
      .mockResolvedValueOnce(stream(second))
    const { acquireLoopback } = await load(getDisplayMedia)

    const result = await acquireLoopback()

    expect(getDisplayMedia).toHaveBeenCalledTimes(2)
    expect(result.getAudioTracks()).toEqual([second])
    expect(first.stop).not.toHaveBeenCalled()
  })

  it('stops the empty audio-only stream when the video fallback rejects', async () => {
    const dead = track('ended')
    const getDisplayMedia = vi
      .fn()
      .mockResolvedValueOnce(stream(dead))
      .mockRejectedValueOnce(new DOMException('denied', 'NotAllowedError'))
    const { acquireLoopback } = await load(getDisplayMedia)

    await expect(acquireLoopback()).rejects.toThrow('denied')
    expect(dead.stop).toHaveBeenCalledOnce()
    expect(getDisplayMedia).toHaveBeenCalledTimes(2)
  })
})
