import { afterEach, describe, expect, it, vi } from 'vitest'
import { setMeetingLive } from './capture-rights-flow'
import {
  MEETING_AUDIO_TEST_BUDGET_MS,
  SILENCE_PEAK,
  browserMeetingAudioDeps,
  framePeak,
  runMeetingAudioTest,
  type MeetingAudioTestDeps
} from './meeting-audio-test'

function fakes(peaks: number[], over: Partial<MeetingAudioTestDeps> = {}) {
  const order: string[] = []
  const track = { stop: vi.fn(() => order.push('track.stop')), readyState: 'live' }
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] } as unknown as MediaStream
  let polls = 0
  let clock = 0
  const deps: MeetingAudioTestDeps = {
    armAudio: vi.fn(async (on: boolean) => {
      order.push(`arm:${on}`)
      return true
    }),
    acquireLoopback: vi.fn(async () => {
      order.push('acquire')
      return stream
    }),
    createProbe: vi.fn(() => ({
      peak: () => peaks[Math.min(polls++, peaks.length - 1)] ?? 0,
      close: vi.fn(() => order.push('probe.close'))
    })),
    playTone: vi.fn(async () => {
      order.push('tone.start')
      return { stop: () => order.push('tone.stop') }
    }),
    wait: vi.fn(async (ms: number) => {
      clock += ms
    }),
    now: () => clock,
    ...over
  }
  return { deps, order, track, elapsed: () => clock }
}

describe('framePeak', () => {
  it('is the largest absolute sample', () => {
    expect(framePeak(Float32Array.from([0, -0.4, 0.1]))).toBeCloseTo(0.4)
    expect(framePeak(new Float32Array(0))).toBe(0)
  })
})

describe('runMeetingAudioTest', () => {
  it('plays a tone to the default output and passes once the loopback hears non-silent frames', async () => {
    const { deps, order } = fakes([0, 0, 0.2])
    expect(await runMeetingAudioTest(deps)).toEqual({ state: 'passed' })
    expect(order.indexOf('tone.start')).toBeGreaterThan(order.indexOf('acquire'))
    expect(order[0]).toBe('arm:true')
    expect(order[order.length - 1]).toBe('arm:false')
  })

  it('silence for the whole budget fails with no-system-audio, within about 3 seconds', async () => {
    const { deps, elapsed } = fakes([0])
    expect(await runMeetingAudioTest(deps)).toEqual({ state: 'failed', reason: 'no-system-audio' })
    expect(MEETING_AUDIO_TEST_BUDGET_MS).toBe(3000)
    expect(elapsed()).toBeLessThanOrEqual(3200)
  })

  it('a level at the noise floor is still silence', async () => {
    const { deps } = fakes([SILENCE_PEAK / 2])
    expect((await runMeetingAudioTest(deps)).state).toBe('failed')
  })

  it('stops the tone, the probe, every track and releases the arm on every path', async () => {
    const ok = fakes([0.3])
    await runMeetingAudioTest(ok.deps)
    expect(ok.order).toEqual(
      expect.arrayContaining(['tone.stop', 'probe.close', 'track.stop', 'arm:false'])
    )
    const silent = fakes([0])
    await runMeetingAudioTest(silent.deps)
    expect(silent.order).toEqual(expect.arrayContaining(['tone.stop', 'probe.close', 'track.stop', 'arm:false']))
  })

  it('a refused capture is blocked by permission, not a hearing failure, and still disarms', async () => {
    const err = Object.assign(new Error('denied'), { name: 'NotAllowedError' })
    const { deps, order } = fakes([0], { acquireLoopback: vi.fn(async () => Promise.reject(err)) })
    expect(await runMeetingAudioTest(deps)).toEqual({ state: 'blocked', reason: 'permission' })
    expect(order).toContain('arm:false')
    expect(deps.playTone).not.toHaveBeenCalled()
  })

  it('an arm that main refuses is blocked as not-armed and acquires nothing', async () => {
    const { deps } = fakes([0], { armAudio: vi.fn(async () => false) })
    expect(await runMeetingAudioTest(deps)).toEqual({ state: 'blocked', reason: 'not-armed' })
    expect(deps.acquireLoopback).not.toHaveBeenCalled()
  })

  it('a tone that cannot play is unavailable, never a pass', async () => {
    const { deps, track } = fakes([0.5], { playTone: vi.fn(async () => Promise.reject(new Error('no output'))) })
    expect(await runMeetingAudioTest(deps)).toEqual({ state: 'blocked', reason: 'unavailable' })
    expect(track.stop).toHaveBeenCalled()
  })

  it('keeps nothing: the result carries a verdict only', async () => {
    const { deps } = fakes([0.4])
    expect(Object.keys(await runMeetingAudioTest(deps))).toEqual(['state'])
  })

  it('does not arm audio or play a tone while a meeting is live', async () => {
    const { deps } = fakes([0.4], { meetingLive: () => true })
    expect(await runMeetingAudioTest(deps)).toEqual({ state: 'blocked', reason: 'not-armed' })
    expect(deps.armAudio).not.toHaveBeenCalled()
    expect(deps.playTone).not.toHaveBeenCalled()
    expect(deps.acquireLoopback).not.toHaveBeenCalled()
  })

  it('does not disarm if a meeting starts after the arm and before the tone', async () => {
    let live = false
    const { deps, order } = fakes([0.4])
    const arm = deps.armAudio
    deps.meetingLive = () => live
    deps.armAudio = vi.fn(async (on: boolean) => {
      const ok = await arm(on)
      if (on) live = true
      return ok
    })
    expect(await runMeetingAudioTest(deps)).toEqual({ state: 'blocked', reason: 'not-armed' })
    expect(order).toContain('arm:true')
    expect(order).not.toContain('arm:false')
    expect(deps.playTone).not.toHaveBeenCalled()
  })
})

describe('browser meeting-audio wiring', () => {
  afterEach(() => setMeetingLive(false))

  it('reports a live meeting so the tone stays off', () => {
    setMeetingLive(true)
    expect(browserMeetingAudioDeps().meetingLive?.()).toBe(true)
    setMeetingLive(false)
    expect(browserMeetingAudioDeps().meetingLive?.()).toBe(false)
  })
})
