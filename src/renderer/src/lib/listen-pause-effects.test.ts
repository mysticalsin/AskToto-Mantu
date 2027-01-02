import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MeetingPhase } from '@shared/meeting-phase'
import {
  beginListenPauseEffects,
  createListenPauseController,
  resumeListenChannels,
  type ListenPauseEffectHost,
  type ListenPauseRuntime
} from './listen-pause-effects'

function flush(): Promise<void> {
  return Promise.resolve()
    .then(() => Promise.resolve())
    .then(() => Promise.resolve())
    .then(() => Promise.resolve())
}

function controller(askPause: (setPhase: (phase: MeetingPhase) => void) => Promise<boolean>) {
  let phase: MeetingPhase = 'capturing'
  const effects = vi.fn()
  const resume = vi.fn()
  const commitPause = vi.fn(() => {
    if (phase === 'capturing') phase = 'paused'
    return phase
  })
  const runtime = (): ListenPauseRuntime => ({
    phase: () => phase,
    admitted: () => true,
    live: () => true,
    paused: () => phase === 'paused',
    stopping: () => false,
    epoch: () => 4,
    askPause: () =>
      askPause((next) => {
        phase = next
      }),
    commitPause,
    resumeOpenChannels: resume,
    beginEffects: effects
  })
  return { ctl: createListenPauseController(runtime), effects, resume, commitPause }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('createListenPauseController', () => {
  it('runs pause effects once when main is already paused before accept', async () => {
    const { ctl, effects, resume, commitPause } = controller(async (setPhase) => {
      setPhase('paused')
      return true
    })
    ctl.pause()
    await flush()
    expect(effects).toHaveBeenCalledTimes(1)
    expect(effects).toHaveBeenCalledWith(4)
    expect(commitPause).not.toHaveBeenCalled()
    expect(resume).not.toHaveBeenCalled()
    expect(ctl.hold()).toBe(false)
  })

  it('runs pause effects once when main is already paused and then refuses', async () => {
    const { ctl, effects, resume, commitPause } = controller(async (setPhase) => {
      setPhase('paused')
      return false
    })
    ctl.pause()
    await flush()
    expect(effects).toHaveBeenCalledTimes(1)
    expect(commitPause).not.toHaveBeenCalled()
    expect(resume).not.toHaveBeenCalled()
    expect(ctl.hold()).toBe(false)
  })

  it('runs pause effects once when main is already paused and the call throws', async () => {
    const { ctl, effects, resume } = controller(async (setPhase) => {
      setPhase('paused')
      throw new Error('phase ipc failed')
    })
    ctl.pause()
    await flush()
    expect(effects).toHaveBeenCalledTimes(1)
    expect(resume).not.toHaveBeenCalled()
    expect(ctl.hold()).toBe(false)
  })

  it('runs pause effects once when main is already paused and the call times out', async () => {
    vi.useFakeTimers()
    const { ctl, effects, resume } = controller(
      (setPhase) =>
        new Promise(() => {
          setPhase('paused')
        })
    )
    ctl.pause()
    await flush()
    await vi.advanceTimersByTimeAsync(8000)
    await flush()
    expect(effects).toHaveBeenCalledTimes(1)
    expect(resume).not.toHaveBeenCalled()
    expect(ctl.hold()).toBe(false)
  })

  it('runs pause effects once when main accepts only after the time limit and publishes paused', async () => {
    vi.useFakeTimers()
    let publish: (phase: MeetingPhase) => void = () => undefined
    const { ctl, effects } = controller((setPhase) => {
      publish = setPhase
      return new Promise(() => undefined)
    })
    ctl.pause()
    await vi.advanceTimersByTimeAsync(8000)
    await flush()
    expect(effects).not.toHaveBeenCalled()
    publish('paused')
    ctl.afterCommit('capturing', 'paused', false)
    ctl.afterCommit('paused', 'paused', false)
    expect(effects).toHaveBeenCalledTimes(1)
    expect(effects).toHaveBeenCalledWith(4)
    expect(ctl.hold()).toBe(false)
  })

  it('leaves the effects to the answer while the pause call is still open', async () => {
    let answer: (accepted: boolean) => void = () => undefined
    const { ctl, effects } = controller((setPhase) => {
      setPhase('paused')
      return new Promise((resolve) => {
        answer = resolve
      })
    })
    ctl.pause()
    ctl.afterCommit('capturing', 'paused', false)
    expect(effects).not.toHaveBeenCalled()
    answer(true)
    await flush()
    expect(effects).toHaveBeenCalledTimes(1)
  })
})

describe('beginListenPauseEffects', () => {
  it('names a rejected pause suspend and leaves the error text out of the log', async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const error = new Error('device label')
    error.name = 'InvalidStateError'
    const ctx = {
      state: 'running',
      suspend: vi.fn(async () => {
        throw error
      })
    }
    beginListenPauseEffects({
      epoch: 1,
      broker: false,
      channels: () => ({ you: { ctx, worklet: { port: { postMessage: () => undefined } } } }),
      queueEmpty: () => true,
      busy: () => false,
      paused: () => true,
      stillThisEpoch: () => true,
      admissionOpen: () => true,
      controller: () => null,
      markFinalizing: () => undefined,
      markBrokerComplete: () => undefined,
      retain: () => undefined,
      closeChannel: () => undefined,
      releaseController: () => undefined,
      fail: () => undefined,
      setReady: () => undefined,
      dropTracks: () => undefined,
      setLoadingFalse: () => undefined,
      armBrokerPause: () => undefined,
      finishBrokerPause: () => undefined,
      clearWarning: () => undefined,
      clearWatchdog: () => undefined
    } as unknown as ListenPauseEffectHost)
    await vi.advanceTimersByTimeAsync(80)
    await flush()
    expect(warn).toHaveBeenCalledWith('[listen] pause suspend failed:', 'InvalidStateError')
    const logged = warn.mock.calls.some((call) => call.some((part) => String(part).includes('device label')))
    expect(logged).toBe(false)
  })
})

describe('what the worklets are told', () => {
  const open = () => {
    const told: Record<'you' | 'them', string[]> = { you: [], them: [] }
    const order: string[] = []
    const channel = (speaker: 'you' | 'them') => ({
      ctx: {
        state: 'running',
        suspend: async () => void order.push(`${speaker} sleeps`),
        resume: async () => void order.push(`${speaker} wakes`)
      },
      worklet: {
        port: {
          postMessage: (message: string) => {
            told[speaker].push(message)
            order.push(`${speaker} ${message}`)
          }
        }
      }
    })
    return { told, order, channels: { you: channel('you'), them: channel('them') } }
  }

  it("says 'pause' once to each side, before the last words are decoded and before the audio sleeps", async () => {
    vi.useFakeTimers()
    const { told, order, channels } = open()
    let busy = true
    beginListenPauseEffects({
      epoch: 1,
      broker: false,
      channels: () => channels,
      queueEmpty: () => true,
      busy: () => busy,
      paused: () => true,
      stillThisEpoch: () => true,
      controller: () => null,
      dropTracks: () => undefined,
      setLoadingFalse: () => undefined,
      clearWarning: () => undefined,
      clearWatchdog: () => undefined
    } as unknown as ListenPauseEffectHost)
    expect(told).toEqual({ you: ['pause'], them: ['pause'] })
    await vi.advanceTimersByTimeAsync(400)
    expect(order).toEqual(['you pause', 'them pause'])
    busy = false
    await vi.advanceTimersByTimeAsync(400)
    expect(order).toEqual(['you pause', 'them pause', 'you sleeps', 'them sleeps'])
  })

  it("says 'resume' to each side before its audio wakes up", async () => {
    const { order, channels } = open()
    resumeListenChannels(channels as never)
    await flush()
    expect(order).toEqual(['you resume', 'you wakes', 'them resume', 'them wakes'])
  })
})

describe('resumeListenChannels', () => {
  it('names a rejected pause resume and leaves the error text out of the log', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const error = new Error('device label')
    error.name = 'NotAllowedError'
    const mod = await import('./listen-pause-effects')
    const resume = mod.resumeListenChannels
    expect(typeof resume).toBe('function')
    resume?.({
      you: {
        ctx: {
          state: 'suspended',
          resume: async () => {
            throw error
          }
        }
      }
    } as never)
    await flush()
    expect(warn).toHaveBeenCalledWith('[listen] pause resume failed:', 'NotAllowedError')
    const logged = warn.mock.calls.some((call) => call.some((part) => String(part).includes('device label')))
    expect(logged).toBe(false)
  })

  it('does not warn when a closed context refuses to resume', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const mod = await import('./listen-pause-effects')
    expect(typeof mod.resumeListenChannels).toBe('function')
    mod.resumeListenChannels?.({
      you: {
        ctx: {
          state: 'closed',
          resume: async () => {
            throw new Error('closed')
          }
        }
      }
    } as never)
    await flush()
    expect(warn).not.toHaveBeenCalled()
  })
})
