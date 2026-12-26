import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  admittedOverflow,
  MAX_PARKED_SPEECH_SAMPLES,
  missingSpeechSamples,
  MODEL_FALLBACK_NOTE,
  offerParkedWindow,
  syncAdmittedEpoch
} from './listen-admitted-queue'
import { offerWindow } from './listen-queue-policy'
import { createListenStopController } from './listen-stop-controller'
import { FINISHING_MSG, MODEL_FAILED_STOP_MSG } from './listen-stop-drain'

type Window = { speaker: string; audio: Float32Array; partial?: boolean }

/** Stop pressed while the offline Whisper model is still loading, with 61 s of speech waiting. */
function session(install: () => Promise<{ ok: boolean; error?: string; state?: { ready: boolean } }>) {
  const phase = { current: { phase: 'capturing', admitted: true, error: null as string | null } }
  let ready = false
  const committed: number[] = []
  const notes: (string | null)[] = []
  const queue = { current: [] as Window[] }
  syncAdmittedEpoch(queue, 1)
  for (let i = 0; i < 11; i += 1) queue.current.push({ speaker: 'you', audio: new Float32Array(16_000 * 6).fill(0.25) })
  vi.stubGlobal('window', {
    toto: {
      whisperSherpaFeed: async () => '',
      whisperTierState: async () => ({ ready: false, available: true, progress: 0.9, status: 'downloading' }),
      whisperTierInstall: install
    }
  })
  const host: Record<string, unknown> = {
    sessionRef: phase,
    engineRef: { current: 'whisper' },
    asrLanguageRef: { current: 'auto' },
    queue,
    busy: { current: false },
    workerRef: { current: null },
    workerIdleTimer: { current: null },
    channels: { current: {} },
    drainTimerRef: { current: null },
    stopDrainRef: { current: null },
    nextStopRequestRef: { current: 1 },
    sessionEpochRef: { current: 1 },
    sessionStartedAtRef: { current: 1 },
    cloudCaptureIdRef: { current: null },
    cloudSttUnsubRef: { current: null },
    cloudSttPushesRef: { current: new Map() },
    cloudSttFinalizingRef: { current: false },
    activeBrokerSpeechRef: { current: null },
    brokerRetainedStreamsRef: { current: {} },
    brokerStopCallbacksRef: { current: [] },
    captureStateRef: { current: { clear: () => {} } },
    activeMicTrackRef: { current: null },
    micAcquisitionAbortRef: { current: null },
    captureHealthRef: { current: null },
    loadFailedRef: { current: false },
    themDegradedRef: { current: null },
    themRunRef: { current: '' },
    parakeetFailures: { current: 0 },
    pendingWhisperEmbedRef: { current: null },
    pendingWhisperStartedAtRef: { current: undefined },
    commitSession: (action: { type: string; error?: string | null }) => {
      if (action.type === 'STOP_BEGIN') phase.current.phase = 'stopping'
      if (action.type === 'STOP_DRAINED')
        phase.current = { ...phase.current, phase: 'drained', error: action.error ?? null }
      return phase.current
    },
    setState: (value: unknown) => {
      const next = typeof value === 'function' ? value({ error: phase.current.error }) : value
      phase.current.error = (next as { error: string | null }).error
      notes.push(phase.current.error)
    },
    readyNow: () => ready,
    setReadyNow: (value: boolean) => void (ready = value),
    liveNow: () => phase.current.phase === 'capturing',
    pausedNow: () => false,
    stoppingNow: () => phase.current.phase === 'stopping',
    crashedNow: () => false,
    pump: () => {
      while (ready && queue.current.length) committed.push(queue.current.shift()!.audio.length)
    }
  }
  for (const name of [
    'notifyMeetingPhase',
    'clearStartToken',
    'clearNoSpeechWarning',
    'clearProvisional',
    'closeChannel',
    'disarmNetworkRetry',
    'releaseMeetingAdmission'
  ])
    host[name] = () => Promise.resolve(true)
  const controller = createListenStopController(() => host)
  const stop = () => new Promise<void>((resolve) => controller.stop(() => resolve()))
  return { stop, committed, notes, phase }
}

afterEach(() => vi.unstubAllGlobals())

describe('Stop while the speech model is still loading', () => {
  it('waits for the model, shows it is finishing, and transcribes what was captured', async () => {
    const s = session(() => new Promise((done) => setTimeout(() => done({ ok: true, state: { ready: true } }), 200)))
    await s.stop()
    expect(s.committed).toHaveLength(11)
    expect(s.notes).toContain(FINISHING_MSG)
    expect(s.phase.current.error).toBeNull()
  })

  it('takes the note about the model used at Start away with the meeting', async () => {
    const s = session(async () => ({ ok: true, state: { ready: true } }))
    s.phase.current.error = MODEL_FALLBACK_NOTE
    await s.stop()
    expect(s.phase.current.error).toBeNull()
  })

  it('says the model failed, what to do and how much is missing', async () => {
    const s = session(async () => ({ ok: false, error: 'disk full' }))
    await s.stop()
    expect(s.phase.current.error).toContain(MODEL_FAILED_STOP_MSG)
    expect(s.phase.current.error).toContain('About 66 seconds of speech could not be transcribed.')
  })
})

describe('captured speech is bounded without losing the start', () => {
  it('keeps the first 30 minutes and counts what no longer fits', () => {
    const queue = {}
    const slot = syncAdmittedEpoch(queue, 1)
    const minute = new Float32Array(16_000 * 60).fill(0.25)
    const live: Window[] = [{ speaker: 'them', audio: minute }]
    const overflow = admittedOverflow<Window>(queue)
    for (let i = 0; i < 32; i += 1)
      offerParkedWindow(live, overflow, { speaker: 'them', audio: minute }, false, 1, offerWindow, slot)
    expect(overflow.length * minute.length).toBe(MAX_PARKED_SPEECH_SAMPLES)
    expect(live).toHaveLength(1)
    expect(missingSpeechSamples(queue, live, false)).toBe(33 * minute.length)
  })
})
