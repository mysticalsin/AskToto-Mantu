import { afterEach, describe, expect, it, vi } from 'vitest'
vi.mock('./keys', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./keys')>()),
  isWindows: false
}))

import { runLoopbackSelfTest } from './loopback-self-test'

/**
 * M2-0429 — onboarding's "Meeting audio & screen" row turns green only on a REAL loopback: a live system-audio
 * track acquired the way Listen acquires it, then stopped. A permission status alone is not proof.
 */
function fakeTrack(readyState: 'live' | 'ended') {
  return { readyState, stop: vi.fn(), applyConstraints: vi.fn(async () => {}) }
}

function install(getDisplayMedia: () => Promise<unknown>) {
  const armAudio = vi.fn(async (_on: boolean) => {})
  vi.stubGlobal('window', { toto: { armAudio } })
  vi.stubGlobal('navigator', { platform: 'MacIntel', mediaDevices: { getDisplayMedia: vi.fn(getDisplayMedia) } })
  return { armAudio }
}

function stream(audio: ReturnType<typeof fakeTrack>[], video: ReturnType<typeof fakeTrack>[] = [fakeTrack('live')]) {
  return { getAudioTracks: () => audio, getTracks: () => [...audio, ...video] }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('runLoopbackSelfTest', () => {
  it('passes on a live system-audio track, then stops every track and disarms', async () => {
    const audio = fakeTrack('live')
    const video = fakeTrack('live')
    const { armAudio } = install(async () => stream([audio], [video]))
    await expect(runLoopbackSelfTest()).resolves.toEqual({ state: 'passed' })
    expect(audio.stop).toHaveBeenCalled()
    expect(video.stop).toHaveBeenCalled()
    expect(armAudio.mock.calls.map((c) => c[0])).toEqual([true, false])
    // A setup self-test says so, so it never pauses the speech download.
    expect(armAudio.mock.calls.every((c) => c[1] === 'self-test')).toBe(true)
  })

  it('waits for the system audio track that arrives after the video stream', async () => {
    const audio = fakeTrack('live')
    const video = fakeTrack('live')
    let audios: ReturnType<typeof fakeTrack>[] = []
    let observedEmpty = false
    const listeners = new Set<() => void>()
    const stream = {
      getAudioTracks: () => {
        if (audios.length === 0) observedEmpty = true
        return audios
      },
      getTracks: () => [...audios, video],
      addEventListener: (_event: string, cb: () => void) => {
        listeners.add(cb)
      },
      removeEventListener: (_event: string, cb: () => void) => {
        listeners.delete(cb)
      }
    }
    let deliver: (value: unknown) => void = () => undefined
    const gate = new Promise((resolve) => {
      deliver = resolve
    })
    install(() => gate)
    const pending = runLoopbackSelfTest()
    deliver(stream)
    for (let i = 0; i < 8; i++) await Promise.resolve()
    expect(observedEmpty).toBe(true)
    expect(video.stop).not.toHaveBeenCalled()
    expect(listeners.size).toBeGreaterThan(0)
    audios = [audio]
    for (const listener of listeners) listener()
    await expect(pending).resolves.toEqual({ state: 'passed' })
  })

  it('fails when the grant came back without a live audio track', async () => {
    const audio = fakeTrack('ended')
    install(async () => stream([audio]))
    await expect(runLoopbackSelfTest()).resolves.toEqual({ state: 'failed', reason: 'no-system-audio' })
    expect(audio.stop).toHaveBeenCalled()
  })

  it('fails (never throws) when main denies the capture, and still disarms', async () => {
    const { armAudio } = install(async () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError')))
    await expect(runLoopbackSelfTest()).resolves.toEqual({ state: 'blocked', reason: 'permission' })
    expect(armAudio).toHaveBeenLastCalledWith(false, 'self-test')
  })
})
