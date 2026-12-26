import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runLoopbackSelfTest } from './loopback-self-test'

function fakeTrack(readyState: 'live' | 'ended') {
  return { readyState, stop: vi.fn(), applyConstraints: vi.fn(async () => {}) }
}

function install(options: {
  arm?: () => Promise<boolean | void>
  getDisplayMedia: () => Promise<unknown>
}) {
  const armAudio = vi.fn(options.arm ?? (async () => true))
  vi.stubGlobal('window', { toto: { armAudio } })
  vi.stubGlobal('navigator', { platform: 'MacIntel', mediaDevices: { getDisplayMedia: vi.fn(options.getDisplayMedia) } })
  return { armAudio }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('meeting audio test reasons', () => {
  it('has no skip or xfail in this file', () => {
    const src = readFileSync(new URL('./loopback-self-test.reasons.test.ts', import.meta.url), 'utf8')
    expect(src).not.toMatch(/\b(?:it|test|describe)\.skip\b|\bxit\(|\bxdescribe\(|\bit\.todo\(/)
  })

  it('reports a missing permission instead of a hearing failure', async () => {
    install({
      getDisplayMedia: async () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError'))
    })
    await expect(runLoopbackSelfTest()).resolves.toEqual({ state: 'blocked', reason: 'permission' })
  })

  it('reports that the test could not arm, and does not open capture', async () => {
    const getDisplayMedia = vi.fn(async () => {
      throw new Error('should not capture')
    })
    install({ arm: async () => false, getDisplayMedia })
    await expect(runLoopbackSelfTest()).resolves.toEqual({ state: 'blocked', reason: 'not-armed' })
    expect(getDisplayMedia).not.toHaveBeenCalled()
  })

  it('reports an unavailable test when capture throws for another reason', async () => {
    install({ getDisplayMedia: async () => Promise.reject(new Error('display media handler down')) })
    await expect(runLoopbackSelfTest()).resolves.toEqual({ state: 'blocked', reason: 'unavailable' })
  })

  it('reports a real hearing failure only after a stream comes back with no system audio', async () => {
    const audio = fakeTrack('ended')
    const video = fakeTrack('live')
    install({
      getDisplayMedia: async () => ({
        getAudioTracks: () => [audio],
        getTracks: () => [audio, video],
        addEventListener: () => undefined,
        removeEventListener: () => undefined
      })
    })
    await expect(runLoopbackSelfTest()).resolves.toEqual({ state: 'failed', reason: 'no-system-audio' })
  })

  it('passes when the system track appears on a later poll and the stream has no addtrack event', async () => {
    const audio = fakeTrack('live')
    const video = fakeTrack('live')
    let audios: ReturnType<typeof fakeTrack>[] = []
    install({
      getDisplayMedia: async () => ({
        getAudioTracks: () => audios,
        getTracks: () => [...audios, video]
      })
    })
    const pending = runLoopbackSelfTest()
    setTimeout(() => {
      audios = [audio]
    }, 20)
    await expect(pending).resolves.toEqual({ state: 'passed' })
    expect(video.stop).toHaveBeenCalled()
  })

  it('the setup row tells a blocked test apart from a hearing failure', async () => {
    // Behaviour of the row's verdict: a test that could not run is 'blocked', never 'failed'.
    const mod = (await import('../components/CaptureRightRow')) as {
      toVerdict?: (result: { state: string; reason?: string }) => { state: string; reason?: string }
    }
    expect(typeof mod.toVerdict).toBe('function')
    const verdict = mod.toVerdict!
    expect(verdict({ state: 'passed' })).toEqual({ state: 'passed' })
    expect(verdict({ state: 'failed', reason: 'no-system-audio' })).toEqual({ state: 'failed' })
    expect(verdict({ state: 'blocked', reason: 'permission' })).toEqual({ state: 'blocked', reason: 'permission' })
    expect(verdict({ state: 'blocked', reason: 'not-armed' })).toEqual({ state: 'blocked', reason: 'not-armed' })
    expect(verdict({ state: 'blocked', reason: 'unavailable' })).toEqual({
      state: 'blocked',
      reason: 'unavailable'
    })
    expect(verdict({ state: 'blocked', reason: 'no-system-audio' })).toEqual({ state: 'blocked' })
    expect(verdict({ state: 'nope' })).toEqual({ state: 'blocked' })
  })
})
