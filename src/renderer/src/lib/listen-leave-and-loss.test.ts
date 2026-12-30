/** Leaving while speech is still waiting, and saying truthfully what was not kept. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  admittedOverflow,
  MAX_PARKED_SPEECH_SAMPLES,
  missingSpeechSamples,
  noteBacklog,
  offerParkedWindow,
  syncAdmittedEpoch
} from './listen-admitted-queue'
import { offerWindow } from './listen-queue-policy'
import * as quit from './quit-flush'
import * as drain from './listen-stop-drain'
import { createListenStopController } from './listen-stop-controller'

type Window = { speaker: string; audio: Float32Array; partial?: boolean }

/** Stop pressed while the offline Whisper model is still loading, with 61 s of speech waiting. */
function session(install: () => Promise<{ ok: boolean; error?: string; state?: { ready: boolean } }>) {
  const phase = { current: { phase: 'capturing', admitted: true, error: null as string | null } }
  let ready = false
  const committed: number[] = []
  const notes: (string | null)[] = []
  const queue = { current: [] as Window[] }
  const marked: string[] = []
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
    appendNote: (text: string) => void marked.push(text),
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
  return {
    stop,
    committed,
    notes,
    phase,
    marked,
    host,
    controller: controller as unknown as { endStopWait?: () => boolean }
  }
}

afterEach(() => vi.unstubAllGlobals())

const MISSING = 'About 66 seconds of speech could not be transcribed.'
const speech = (seconds: number): Float32Array => new Float32Array(16_000 * seconds).fill(0.25)
type Note = { error: string | null }
const holder = (error: string | null = null) => {
  const state: Note = { error }
  return { state, set: (next: (s: Note) => Note) => void Object.assign(state, next(state)) }
}

describe('a second Start during a model-load wait', () => {
  it('ends the wait, reports the missing seconds, marks the meeting and carries the notice forward', async () => {
    const s = session(() => new Promise(() => {}))
    const stopped = s.stop()
    await new Promise((r) => setTimeout(r, 100))
    expect(s.controller.endStopWait?.()).toBe(true)
    await Promise.race([stopped, new Promise((_, no) => setTimeout(() => no(new Error('still waiting')), 2_000))])
    expect(s.phase.current.error).toContain(MISSING)
    expect(s.marked).toEqual([MISSING])
    const carried = (drain as unknown as { takeCarriedNotice?: () => string | null }).takeCarriedNotice?.()
    expect(carried).toBe(`Last meeting: ${MISSING}`)
  })
})

describe('a meeting thrown away while Stop waits for the model', () => {
  it.each([
    'during the drain',
    'with the Stop itself'
  ])('ends at once and reports nothing missing (%s)', async (when) => {
    const s = session(() => new Promise(() => {}))
    const controller = s.controller as unknown as { stop: (done?: () => void, end?: 'discard') => void }
    const stopped = new Promise<void>((resolve) => {
      if (when === 'with the Stop itself') return controller.stop(() => resolve(), 'discard')
      controller.stop(() => resolve())
      setTimeout(() => controller.stop(undefined, 'discard'), 100)
    })
    await Promise.race([stopped, new Promise((_, no) => setTimeout(() => no(new Error('still waiting')), 2_000))])
    expect(s.phase.current.error).toBeNull()
    expect(s.marked).toEqual([])
    expect(drain.takeCarriedNotice()).toBeNull()
  })
})

describe('a meeting thrown away while a window is still decoding', () => {
  // A reply of the Whisper worker names no meeting: the next one would take it for its own.
  it.each([
    ['ends', 'a decode in flight', true, 1],
    ['keeps', 'nothing decoding', false, 0]
  ])('%s the Whisper worker with %s', async (_what, _with, decoding, ended) => {
    const s = session(() => new Promise(() => {}))
    const terminate = vi.fn()
    const worker = s.host.workerRef as { current: unknown }
    worker.current = { terminate }
    ;(s.host.busy as { current: boolean }).current = decoding
    const controller = s.controller as unknown as { stop: (done: () => void, end: 'discard') => void }
    await new Promise<void>((resolve) => controller.stop(() => resolve(), 'discard'))
    expect(terminate).toHaveBeenCalledTimes(ended)
    expect(worker.current === null).toBe(decoding)
  })
})

describe('an objection heard while the model is still loading', () => {
  it.each(['with the Stop itself', 'during the drain'])('promises no save while it finishes (%s)', async (when) => {
    const s = session(() => new Promise(() => {}))
    const controller = s.controller as unknown as {
      stop: (done?: () => void, end?: 'objected') => void
      endStopWait: () => boolean
    }
    if (when === 'during the drain') controller.stop()
    controller.stop(undefined, 'objected')
    await new Promise((r) => setTimeout(r, 100))
    expect(s.phase.current.error).not.toBe(drain.FINISHING_MSG)
    expect(controller.endStopWait()).toBe(true) // still waiting for the words
  })
})

describe('the 30 minute bound', () => {
  it('says new speech is no longer kept, also while the model is loading', () => {
    const queue = { current: [] as Window[] }
    const slot = syncAdmittedEpoch(queue, 1)
    const half = speech(MAX_PARKED_SPEECH_SAMPLES / 16_000 / 2)
    const overflow = admittedOverflow<Window>(queue)
    queue.current.push({ speaker: 'them', audio: half })
    for (let i = 0; i < 3; i += 1)
      offerParkedWindow(queue.current, overflow, { speaker: 'them', audio: half }, false, 1, offerWindow, slot)
    const note = holder()
    noteBacklog(queue, false, note.set)
    expect(note.state.error).toContain('no longer being kept')
  })

  it('measures each window once, never rescanning waiting audio', () => {
    const audio = speech(2)
    const live = [{ speaker: 'you', audio }]
    expect(missingSpeechSamples({}, live, false)).toBe(audio.length)
    audio.fill(0)
    expect(missingSpeechSamples({}, live, false)).toBe(audio.length)
  })
})

describe('leaving with speech still waiting', () => {
  it('asks first and says how much would be lost', async () => {
    vi.stubGlobal('window', {})
    const queue = { current: [{ speaker: 'you', audio: speech(12) }] }
    syncAdmittedEpoch(queue, 1)
    noteBacklog(queue, true, holder().set)
    const asked: string[] = []
    const guard = { request: async (input: { message: string }) => (asked.push(input.message), 'cancel') }
    const okToLeave = (quit as unknown as { okToLeave?: (g: unknown) => Promise<boolean> }).okToLeave
    expect(await okToLeave?.(guard)).toBe(false)
    expect(asked.join(' ')).toContain('About 12 seconds')
  })

  it('tells the person to keep the app open', () => {
    expect(drain.FINISHING_MSG).toContain('Keep Métis open until this is done')
  })
})
