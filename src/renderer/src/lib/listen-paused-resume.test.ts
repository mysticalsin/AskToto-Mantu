import { describe, expect, it, vi } from 'vitest'
import { createListenStopController } from './listen-stop-controller'

type Track = { readyState: string; muted?: boolean }

function hostBag(): Record<string, any> {
  const box: Record<string, any> = {
    channels: { current: {} as Record<string, unknown> },
    sessionEpochRef: { current: 4 },
    activeBrokerSpeechRef: { current: null },
    brokerPausePromiseRef: { current: null },
    brokerResumeAfterPauseRef: { current: false },
    resumeBrokerSessionRef: { current: null },
    captureHealthRef: { current: null },
    commitSession: vi.fn(),
    notifyMeetingPhase: vi.fn(async () => true),
    liveNow: () => true,
    pausedNow: () => true,
    stoppingNow: () => false,
    armNoSpeechWarning: vi.fn(),
    audioChannels: { armThemWatchdog: vi.fn() }
  }
  return new Proxy(box, {
    get(target, prop) {
      if (typeof prop !== 'string') return undefined
      if (!(prop in target)) target[prop] = { current: null }
      return target[prop]
    }
  })
}

function audioChannel(tracks: Track[]): {
  stream: { getAudioTracks: () => Track[] }
  ctx: { resume: ReturnType<typeof vi.fn> }
} {
  return {
    stream: { getAudioTracks: () => tracks },
    ctx: { resume: vi.fn(async () => undefined) }
  }
}

/**
 * The controller is built before wantsMicRef and audioRecovery exist on the host.
 * Resume has to read them live. A capture at construction time would miss both.
 */
function resumePaused(options: { you?: Track[] | 'missing'; them?: boolean; wantsMic?: boolean }): {
  recoverMic: ReturnType<typeof vi.fn>
  youResume: ReturnType<typeof vi.fn> | null
  themResume: ReturnType<typeof vi.fn> | null
  commitSession: ReturnType<typeof vi.fn>
} {
  const host = hostBag()
  const you = options.you === 'missing' ? null : audioChannel(options.you ?? [{ readyState: 'ended' }])
  const them = options.them ? audioChannel([{ readyState: 'live', muted: false }]) : null
  if (you) host.channels.current.you = you
  if (them) host.channels.current.them = them
  const recoverMic = vi.fn(async () => undefined)
  const ctl = createListenStopController(() => host)
  host.wantsMicRef = { current: options.wantsMic !== false }
  host.audioRecovery = { recoverMic }
  ctl.resume()
  return {
    recoverMic,
    youResume: you ? you.ctx.resume : null,
    themResume: them ? them.ctx.resume : null,
    commitSession: host.commitSession
  }
}

describe('paused resume on the extracted stop controller', () => {
  it('reopens an ended mic and leaves that context suspended', () => {
    const { recoverMic, youResume, commitSession } = resumePaused({ you: [{ readyState: 'ended' }] })
    expect(commitSession).toHaveBeenCalledWith({ type: 'RESUME', epoch: 4, reopen: false })
    expect(recoverMic).toHaveBeenCalledTimes(1)
    expect(commitSession.mock.invocationCallOrder[0]).toBeLessThan(recoverMic.mock.invocationCallOrder[0] ?? 0)
    expect(youResume).not.toHaveBeenCalled()
  })

  it('reopens a muted live mic and does not unsuspend it', () => {
    const { recoverMic, youResume } = resumePaused({ you: [{ readyState: 'live', muted: true }] })
    expect(recoverMic).toHaveBeenCalledTimes(1)
    expect(youResume).not.toHaveBeenCalled()
  })

  it('reopens when the mic channel is already gone', () => {
    const { recoverMic, youResume } = resumePaused({ you: 'missing' })
    expect(recoverMic).toHaveBeenCalledTimes(1)
    expect(youResume).toBeNull()
  })

  it('reopens when the mic stream has no audio tracks', () => {
    const { recoverMic, youResume } = resumePaused({ you: [] })
    expect(recoverMic).toHaveBeenCalledTimes(1)
    expect(youResume).not.toHaveBeenCalled()
  })

  it.each(['', 'LIVE', 'interrupted', 'ended'])('reopens a mic whose readyState is %j', (readyState) => {
    const { recoverMic, youResume } = resumePaused({ you: [{ readyState }] })
    expect(recoverMic).toHaveBeenCalledTimes(1)
    expect(youResume).not.toHaveBeenCalled()
  })

  it('resumes system audio while only the ended mic is recovered', () => {
    const { recoverMic, youResume, themResume } = resumePaused({
      you: [{ readyState: 'ended' }],
      them: true
    })
    expect(recoverMic).toHaveBeenCalledTimes(1)
    expect(youResume).not.toHaveBeenCalled()
    expect(themResume).toHaveBeenCalledTimes(1)
  })

  it('unsuspends a live unmuted mic and does not reopen it', () => {
    const { recoverMic, youResume } = resumePaused({ you: [{ readyState: 'live' }] })
    expect(recoverMic).not.toHaveBeenCalled()
    expect(youResume).toHaveBeenCalledTimes(1)
  })

  it('unsuspends a live mic when muted is false, even beside an ended track', () => {
    const { recoverMic, youResume } = resumePaused({
      you: [
        { readyState: 'ended', muted: true },
        { readyState: 'live', muted: false }
      ]
    })
    expect(recoverMic).not.toHaveBeenCalled()
    expect(youResume).toHaveBeenCalledTimes(1)
  })

  it('does not reopen an ended mic the session no longer wants', () => {
    const { recoverMic, youResume } = resumePaused({ you: [{ readyState: 'ended' }], wantsMic: false })
    expect(recoverMic).not.toHaveBeenCalled()
    expect(youResume).toHaveBeenCalledTimes(1)
  })
})
