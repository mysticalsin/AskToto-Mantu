import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_VOICE_ACTIONS_SETTINGS } from '@shared/voice-actions-settings'
import type { ChordWatcherEvent } from '../../voice/chord-watcher'
import type { VoiceChordWiringDeps } from '../../voice/chord-wiring'
import type { DictationTarget } from '../desktop-contract'
import type { DictationCaptureHost, DictationCaptureSink } from './dictation-capture-port'
import { createDictationRuntime } from './dictation-runtime'

vi.mock('../../logger', () => ({ auditLog: vi.fn() }))

const chordHooks = vi.hoisted(() => ({ latest: null as VoiceChordWiringDeps | null }))
vi.mock('../../voice/chord-wiring', () => ({
  createVoiceChordWiring: (deps: VoiceChordWiringDeps) => {
    chordHooks.latest = deps
    return {
      start: () => undefined,
      refresh: () => undefined,
      stop: () => undefined,
      onSignedIn: () => undefined,
      onInputSessionStop: () => undefined,
      status: () => 'running'
    }
  }
}))

const NOW = 9_000_000

const target = (): DictationTarget => ({
  appId: 'com.example.editor',
  processInstanceId: 'pid:7',
  windowId: 'w:1',
  elementId: 'e:1',
  focusRevision: 1,
  selectionRevision: 0,
  documentRevision: 'd:1',
  editable: true,
  secure: false,
  observedAtMs: NOW
})

const flush = async (): Promise<void> => {
  for (let i = 0; i < 16; i += 1) await Promise.resolve()
}

function makeCapture() {
  let sink: DictationCaptureSink | null = null
  const previews: string[] = []
  const ended: Array<{ turnId: string; cancelled: boolean }> = []
  const host: DictationCaptureHost = {
    attach: (next) => void (sink = next),
    begin: () => undefined,
    end: (payload) => void ended.push(payload),
    busy: () => false,
    canShow: () => true,
    show: () => undefined,
    configure: () => undefined,
    sendPreview: (text) => void previews.push(text),
    dispose: () => undefined
  }
  return { host, sink: () => sink!, previews, ended }
}

beforeEach(() => {
  chordHooks.latest = null
})

describe('dictation-runtime Track A: speculative pre-decode, HotMic endpointing, and fact-guarded polish', () => {
  it('streams prefix chunks into SpeculativeStreamCoordinator and emits live previews when fastStreamingPreDecode is on', async () => {
    const cap = makeCapture()
    const transcribe = vi.fn(async () => 'hello world')
    const runtime = createDictationRuntime({
      platform: 'darwin',
      qaIdentity: true,
      getSettings: () => ({
        voiceActions: {
          ...DEFAULT_VOICE_ACTIONS_SETTINGS,
          dictation: {
            ...DEFAULT_VOICE_ACTIONS_SETTINGS.dictation,
            enabled: true,
            fastStreamingPreDecode: true,
            livePillPreview: true
          }
        }
      }),
      requireAuth: () => true,
      currentContext: () => ({ authSessionGeneration: 1, contextRevision: 1 }),
      authority: { activeLease: null, hasMeetingReservation: false, hardStop: () => undefined },
      activation: { mint: () => true, revoke: () => undefined },
      window: () => null,
      onboardingActive: () => false,
      availability: () => ({ ok: true }),
      parakeet: { ensure: async () => undefined, transcribe },
      voiceChordMask: () => 0,
      voiceTurnBusy: () => false,
      chordRecorderActive: () => false,
      capture: cap.host,
      ports: {
        target: { captureTarget: async () => ({ kind: 'target', target: target() }) },
        insertion: { insert: async () => ({ outcome: 'unsupported' }) }
      },
      now: () => NOW,
      newTurnId: () => 'turn-spec-1'
    })

    runtime.start()
    const frame = new Float32Array(4_096).fill(0.1)
    for (let i = 0; i < 5; i += 1) cap.sink().onAudioFrame?.(frame)
    await flush()

    expect(transcribe).toHaveBeenCalledTimes(1)
    expect(cap.previews).toContain('hello world')
    runtime.dispose()
  })

  it('fails closed cleanly when speculative transcribe throws and stays off when fastStreamingPreDecode is false', async () => {
    const cap = makeCapture()
    const transcribe = vi.fn(async () => {
      throw new Error('decoder busy')
    })
    const runtime = createDictationRuntime({
      platform: 'darwin',
      qaIdentity: true,
      getSettings: () => ({
        voiceActions: {
          ...DEFAULT_VOICE_ACTIONS_SETTINGS,
          dictation: { ...DEFAULT_VOICE_ACTIONS_SETTINGS.dictation, enabled: true, fastStreamingPreDecode: true }
        }
      }),
      requireAuth: () => true,
      currentContext: () => ({ authSessionGeneration: 1, contextRevision: 1 }),
      authority: { activeLease: null, hasMeetingReservation: false, hardStop: () => undefined },
      activation: { mint: () => true, revoke: () => undefined },
      window: () => null,
      onboardingActive: () => false,
      availability: () => ({ ok: true }),
      parakeet: { ensure: async () => undefined, transcribe },
      voiceChordMask: () => 0,
      voiceTurnBusy: () => false,
      chordRecorderActive: () => false,
      capture: cap.host,
      ports: {
        target: { captureTarget: async () => ({ kind: 'target', target: target() }) },
        insertion: { insert: async () => ({ outcome: 'unsupported' }) }
      },
      now: () => NOW,
      newTurnId: () => 'turn-spec-fail'
    })

    runtime.start()
    const frame = new Float32Array(4_096).fill(0.1)
    for (let i = 0; i < 6; i += 1) cap.sink().onAudioFrame?.(frame)
    await flush()
    expect(transcribe).toHaveBeenCalledTimes(1)
    expect(cap.previews).toEqual([])
    runtime.dispose()

    const capOff = makeCapture()
    const transcribeOff = vi.fn(async () => 'should not run')
    const runtimeOff = createDictationRuntime({
      platform: 'darwin',
      qaIdentity: true,
      getSettings: () => ({
        voiceActions: {
          ...DEFAULT_VOICE_ACTIONS_SETTINGS,
          dictation: { ...DEFAULT_VOICE_ACTIONS_SETTINGS.dictation, enabled: true, fastStreamingPreDecode: false }
        }
      }),
      requireAuth: () => true,
      currentContext: () => ({ authSessionGeneration: 1, contextRevision: 1 }),
      authority: { activeLease: null, hasMeetingReservation: false, hardStop: () => undefined },
      activation: { mint: () => true, revoke: () => undefined },
      window: () => null,
      onboardingActive: () => false,
      availability: () => ({ ok: true }),
      parakeet: { ensure: async () => undefined, transcribe: transcribeOff },
      voiceChordMask: () => 0,
      voiceTurnBusy: () => false,
      chordRecorderActive: () => false,
      capture: capOff.host,
      ports: {
        target: { captureTarget: async () => ({ kind: 'target', target: target() }) },
        insertion: { insert: async () => ({ outcome: 'unsupported' }) }
      },
      now: () => NOW,
      newTurnId: () => 'turn-spec-off'
    })
    runtimeOff.start()
    for (let i = 0; i < 5; i += 1) capOff.sink().onAudioFrame?.(frame)
    await flush()
    expect(transcribeOff).not.toHaveBeenCalled()
    runtimeOff.dispose()
  })

  it('auto-endpoints on silence pause with continuousHotMic and runs custom rules, vocab boost, and fact-guarded polish', async () => {
    const cap = makeCapture()
    const inserted: string[] = []
    const runtime = createDictationRuntime({
      platform: 'darwin',
      qaIdentity: true,
      getSettings: () => ({
        voiceActions: {
          ...DEFAULT_VOICE_ACTIONS_SETTINGS,
          dictation: {
            ...DEFAULT_VOICE_ACTIONS_SETTINGS.dictation,
            enabled: true,
            continuousHotMic: true,
            customSpokenRules: [{ id: 'r1', spoken: 'q four', written: 'Q4', enabled: true }],
            factGuardedPolish: true
          }
        }
      }),
      requireAuth: () => true,
      currentContext: () => ({ authSessionGeneration: 1, contextRevision: 1 }),
      authority: { activeLease: null, hasMeetingReservation: false, hardStop: () => undefined },
      activation: { mint: () => true, revoke: () => undefined },
      window: () => null,
      onboardingActive: () => false,
      availability: () => ({ ok: true }),
      parakeet: { ensure: async () => undefined },
      brainEntities: () => ['Amaris', 'ExCom'],
      polishLlm: async (text) => `${text}.`,
      voiceChordMask: () => 0,
      voiceTurnBusy: () => false,
      chordRecorderActive: () => false,
      capture: cap.host,
      ports: {
        target: { captureTarget: async () => ({ kind: 'target', target: target() }) },
        insertion: {
          insert: async (req) => {
            inserted.push(req.args.text)
            return { outcome: 'unsupported' }
          }
        }
      },
      now: () => NOW,
      newTurnId: () => 'turn-hotmic-1'
    })

    runtime.start()
    chordHooks.latest?.onChordEvent?.({ type: 'armed' } as ChordWatcherEvent)
    await flush()
    expect(runtime.snapshot().state).toBe('listening')

    // 500 ms speech followed by 1.25 s silence -> HotMic auto-stops
    const speechFrame = new Float32Array(4_000).fill(0.08)
    const silenceFrame = new Float32Array(4_000).fill(0.001)
    cap.sink().onAudioFrame?.(speechFrame)
    cap.sink().onAudioFrame?.(speechFrame)
    expect(runtime.snapshot().state).toBe('listening')
    for (let i = 0; i < 5; i += 1) cap.sink().onAudioFrame?.(silenceFrame)
    expect(runtime.snapshot().state).toBe('thinking')
    expect(cap.ended).toEqual([{ turnId: 'turn-hotmic-1', cancelled: false }])

    cap.sink().transcript('turn-hotmic-1', 'review am aris ex com for q four')
    await flush()
    expect(inserted).toEqual(['Review Amaris ExCom for Q4.'])
    runtime.dispose()
  })
})
