/**
 * Hold-to-talk latency through the standalone capture host, with the real recognizer. Skipped unless pointed at a model
 * and a 16 kHz mono 16-bit WAV (METIS_PERF_MODEL_DIR, METIS_PERF_WAV), like the dictation one next to the capture host.
 *
 * It drives the real voice runtime (session, chord wiring seam, shared capture host, turn pipeline and router) with a
 * stand-in HUD that streams the clip as 64 ms frames and the real host recognizer in this process (no Electron, no
 * microphone, no real window). What it therefore measures is Métis's own latency; it does not include the microphone
 * opening in the HUD page or the key watcher's own poll.
 *
 * Measured, per run, in ms:
 *   keyDownToArm       key down (pending start) to the arm command reaching the HUD
 *   holdToCapturing    the hold confirmed (armed verdict) to the microphone reported live
 *   releaseToText      key up to the recognized text reaching the pipeline (the first transcript)
 *   releaseToAnswer    key up to the question being delivered to the Ask path (the answer can start)
 *   keyDownToText      key down to the first transcript, for the clip's own duration of speech
 *   releaseToTextCpuMs CPU time (user plus system, all threads) this process spent between key up and the text: the
 *                      wall figures stretch when the machine is busy, this one does not (it overstates a quiet
 *                      machine's wall time by the recognizer's thread count)
 *
 * The recognizer runs in this process here (in the app it is a utility process), so the first turn's model load also
 * blocks this process's timers: read `first.holdToCapturing` as that block, not as the app's start latency.
 */
import { EventEmitter } from 'node:events'
import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_VOICE_ACTIONS_SETTINGS } from '@shared/voice-actions-settings'
import type { DictationHudCommand, DictationHudEvent } from '@shared/dictation-hud'
import { attachParakeetHost, type ParakeetHostPort } from '../parakeet-asr-host'
import { createDictationCaptureHost, type HudPort } from '../features/dictation-capture/capture-host'
import { createModelWarmer } from '../features/dictation-capture/model-warmer'
import { shareCaptureHost } from '../features/dictation-capture/capture-share'
import type { VoiceChordWiringDeps } from './chord-wiring'
import { createVoiceTurnPipeline } from './voice-turn-handler'
import { createVoiceActionsRuntime } from './voice-actions-runtime'

vi.mock('../logger', () => ({ auditLog: vi.fn() }))
const wiringCalls: VoiceChordWiringDeps[] = []
vi.mock('./chord-wiring', () => ({
  createVoiceChordWiring: (deps: VoiceChordWiringDeps) => {
    wiringCalls.push(deps)
    return {
      start: () => undefined,
      refresh: () => undefined,
      onSignedIn: () => undefined,
      onInputSessionStop: () => undefined,
      stop: () => undefined,
      suspendedReason: () => null,
      status: () => 'running'
    }
  }
}))

const MODEL = process.env.METIS_PERF_MODEL_DIR
const WAV = process.env.METIS_PERF_WAV
const FRAME = 1024
/** The key watcher confirms a hold after this long (chord-watcher's own threshold). */
const HOLD_MS = 250

class HostPort extends EventEmitter implements ParakeetHostPort {
  readonly #waiting = new Map<string, (message: Record<string, unknown>) => void>()
  postMessage(message: Record<string, unknown>): void {
    this.#waiting.get(String(message.id))?.(message)
  }
  start(): void {}
  request(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const id = `r${Math.random().toString(36).slice(2)}`
    return new Promise((resolve) => {
      this.#waiting.set(id, resolve)
      this.emit('message', { data: { ...body, id } })
    })
  }
}

function readClip(path: string): Float32Array {
  const wav = readFileSync(path)
  const pcm = new Int16Array(wav.buffer, wav.byteOffset + 44, (wav.length - 44) >> 1)
  const out = new Float32Array(pcm.length)
  for (let i = 0; i < out.length; i++) out[i] = (pcm[i] as number) / 32768
  return out
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

function rig(clip: Float32Array, warmOn: boolean) {
  wiringCalls.length = 0
  const files = {
    encoder: join(MODEL as string, 'encoder.int8.onnx'),
    decoder: join(MODEL as string, 'decoder.int8.onnx'),
    joiner: join(MODEL as string, 'joiner.int8.onnx'),
    tokens: join(MODEL as string, 'tokens.txt')
  }
  const port = new HostPort()
  attachParakeetHost(port)
  const transcribe = async (samples: Float32Array): Promise<string> =>
    String((await port.request({ type: 'transcribe', files, pcm: new Float32Array(samples).buffer })).text ?? '')
  const warmer = createModelWarmer({
    ready: async () => true,
    warmup: async () => void (await port.request({ type: 'warmup', files })),
    now: Date.now
  })
  let listener: ((event: DictationHudEvent) => void) | null = null
  const frames = Math.ceil(clip.length / FRAME)
  const marks: Record<string, number> = {}
  const hud: HudPort = {
    ready: () => true,
    send(command: DictationHudCommand) {
      if (command.type === 'arm') marks.arm = performance.now()
      if (command.type === 'open') {
        queueMicrotask(() => {
          listener?.({ type: 'opened', turnId: command.turnId, warm: false })
          for (let i = 0; i < frames; i++) {
            listener?.({
              type: 'frame',
              turnId: command.turnId,
              sequence: i,
              samples: clip.slice(i * FRAME, (i + 1) * FRAME)
            })
          }
        })
      }
      if (command.type === 'seal')
        queueMicrotask(() => listener?.({ type: 'sealed', turnId: command.turnId, frameCount: frames }))
    },
    show: () => undefined,
    hide: () => undefined,
    onEvent: (l) => {
      listener = l
      return () => undefined
    },
    dispose: () => undefined
  }
  const host = createDictationCaptureHost({
    hud,
    transcribe,
    micAccess: async () => 'granted',
    micGranted: () => true,
    escape: { register: () => true, unregister: () => undefined },
    focus: { current: () => 'app', onChange: () => () => undefined },
    now: Date.now,
    warm: warmOn ? () => warmer.warm() : undefined
  })
  const shared = shareCaptureHost(host)

  let text = ''
  const pipeline = createVoiceTurnPipeline({
    router: { providerReady: () => false },
    executor: {
      platform: 'darwin',
      execute: async (request) => ({ id: request.id, ok: true, outcome: 'unknown' as const }),
      propose: () => null,
      owner: () => ({ webContentsId: 7, revision: 1 }),
      gate: () => ({
        authenticated: true,
        listenEntitled: true,
        ownerPresent: true,
        ownerVisible: false,
        onboardingExclusive: false,
        lifecycleHooksReady: true,
        meetingReserved: false
      })
    },
    sendAsk: () => void (marks.ask = performance.now())
  })
  const runtime = createVoiceActionsRuntime({
    platform: 'darwin',
    qaIdentity: true,
    getSettings: () => ({ voiceActions: { ...DEFAULT_VOICE_ACTIONS_SETTINGS } }),
    requireAuth: () => true,
    currentContext: () => ({ authSessionGeneration: 1, contextRevision: 1 }),
    authority: { activeLease: null, hasMeetingReservation: false, hardStop: () => undefined } as never,
    activation: { mintFromHardware: () => true, revokeHardware: () => undefined },
    mainFrame: () => null,
    // The Métis window is hidden: the case that did not work before.
    window: () => ({ isDestroyed: () => false, isVisible: () => false, webContents: { send: () => undefined } }),
    onboardingActive: () => false,
    availability: () => ({ ok: true }),
    parakeet: { refreshPresence: async () => true, ensure: async () => undefined, release: async () => undefined },
    speechBusy: () => false,
    voice: { capture: shared.voice },
    turns: {
      handle: (heard, claim) => {
        marks.text = performance.now()
        text = heard
        pipeline.handle(heard, claim)
      }
    },
    notify: () => undefined,
    audit: () => undefined
  })
  runtime.start()
  const wiring = wiringCalls[0] as VoiceChordWiringDeps

  /** Key down, hold confirmed after the watcher's threshold, speak, key up. All times are from the key. */
  return async (): Promise<Record<string, number | string>> => {
    for (const key of Object.keys(marks)) delete marks[key]
    const down = performance.now()
    wiring.onPending?.('start')
    await sleep(HOLD_MS)
    const hold = performance.now()
    runtime.onChordEvent({ type: 'armed' })
    const speakMs = Math.ceil((clip.length / 16_000) * 1000)
    await sleep(speakMs)
    const up = performance.now()
    const cpuUp = process.cpuUsage()
    runtime.onChordEvent({ type: 'released', reason: 'release' })
    while (marks.ask === undefined) await sleep(5)
    const cpu = process.cpuUsage(cpuUp)
    return {
      keyDownToArm: Math.round(((marks.arm ?? down) - down) * 10) / 10,
      holdToCapturing: Math.round((hold - down - HOLD_MS) * 10) / 10,
      releaseToText: Math.round((marks.text as number) - up),
      releaseToAnswer: Math.round(marks.ask - up),
      keyDownToText: Math.round((marks.text as number) - down),
      releaseToTextCpuMs: Math.round((cpu.user + cpu.system) / 1000),
      text
    }
  }
}

describe.skipIf(!MODEL || !WAV)('hold to talk, real recognizer, Métis window hidden', () => {
  it('reports key-down and release latencies, cold (first turn of a launch) and warm', async () => {
    const clip = readClip(WAV as string)
    const run = rig(clip, true)
    const first = await run()
    const warm: Array<Record<string, number | string>> = []
    for (let i = 0; i < 5; i++) warm.push(await run())
    const line = JSON.stringify({ clipSec: Math.round((clip.length / 16_000) * 10) / 10, first, warm })
    if (process.env.METIS_PERF_OUT) appendFileSync(process.env.METIS_PERF_OUT, line + '\n')
    expect(String(first.text).length).toBeGreaterThan(5)
  }, 180_000)
})
