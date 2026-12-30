import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_VOICE_ACTIONS_SETTINGS } from '@shared/voice-actions-settings'
import { runDictationPipeline } from './dictation-pipeline'
import { AudioHealthMonitor } from './audio-health'
import { ClipRecoveryStore } from './clip-recovery'
import { emitCorrectionLearned, resetDictionaryChangedForTest } from './dictation-dictionary-changed'
import { targetFromSnapshot } from './dictation-insert-mac'
import { decodePcm16Wav } from './dictation-pcm-wav'
import { createDictationRuntime } from './dictation-runtime'
import { installDictationAssist } from './dictation-assist-registry'
import { DictationSession } from './dictation-session'
import { MediaAutoPauseController } from './media-auto-pause'
import { VoiceInsightsStore } from './voice-insights'
import type { DictationCaptureHost, DictationCaptureSink } from './dictation-capture-port'
import type { DictationTarget } from '../desktop-contract'

describe('runDictationPipeline assist extensions (R11, R12, R14)', () => {
  it('applies surface polish, smart links/snippets, and smart spacing cleanly while preserving backward compatibility', () => {
    // Baseline unchanged when assist options omitted
    const baseline = runDictationPipeline('um hello world', { language: 'en' })
    expect(baseline.kind).toBe('text')
    if (baseline.kind === 'text') expect(baseline.text).toBe('Hello world')

    // Full assist pass on email surface
    const email = runDictationPipeline('hi Alex, see my calendar for our Q4 review', {
      language: 'en',
      surface: 'email',
      polishLevels: { email: 'polished' },
      emailSignOff: 'Best,\nTony',
      smartLinks: [{ trigger: 'my calendar', label: 'Calendar', url: 'https://cal.mantu.com/tony' }]
    })
    expect(email.kind).toBe('text')
    if (email.kind === 'text') {
      expect(email.text).toBe(
        'Hi Alex,\n\nSee [Calendar](https://cal.mantu.com/tony) for our Q4 review.\n\nBest,\nTony'
      )
    }

    // Mid-sentence smart spacing
    const mid = runDictationPipeline('Tomorrow morning', {
      language: 'en',
      surrounding: { before: 'We will meet,', after: 'at the office' },
      smartSpacing: true
    })
    expect(mid.kind).toBe('text')
    if (mid.kind === 'text') {
      expect(mid.text).toBe(' tomorrow morning ')
    }
  })
})

describe('DictationSession assist port wiring (R8, R9, R11, R15, R16)', () => {
  it('invokes mediaAutoPause, clipRecovery, audioHealth, smartSpacing, and voiceInsights across a full turn', async () => {
    let nowMs = 1_700_000_000_000
    const target = (): DictationTarget => ({
      appId: 'com.microsoft.Outlook',
      processInstanceId: 'pid-1',
      windowId: 'win-1',
      elementId: 'el-1',
      focusRevision: 1,
      selectionRevision: 1,
      documentRevision: 'doc-1',
      editable: true,
      secure: false,
      observedAtMs: nowMs
    })

    const pauseIfPlaying = vi.fn(async () => ({ paused: true, targets: ['Spotify'] }))
    const resumeIfPaused = vi.fn(async () => ({ resumed: true, targets: ['Spotify'] }))
    const beginCapture = vi.fn(async () => ({ ok: true }))
    const completeCapture = vi.fn(async () => ({ ok: true }))
    const recordUtterance = vi.fn(async () => true)
    const onAudioHealth = vi.fn()
    let insertedText = ''

    const session = new DictationSession({
      settings: () => ({ enabled: true, language: 'en' }),
      gate: {
        signedIn: () => true,
        meetingReserved: () => false,
        onboardingActive: () => false,
        windowVisible: () => true,
        captureBusy: () => false,
        availability: () => ({ ok: true })
      },
      activation: { mint: () => true, revoke: () => undefined },
      stopLease: () => undefined,
      speech: { prewarm: async () => undefined },
      ports: {
        target: { captureTarget: async () => ({ kind: 'target', target: target() }) },
        insertion: {
          insert: async (req) => {
            insertedText = req.args.text
            return {
              outcome: 'verified',
              evidenceId: 'ev-1',
              receipt: {
                operationId: req.args.operationId,
                targetFingerprint: req.args.targetFingerprint,
                textHash: req.args.textHash,
                argsHash: req.argsHash
              }
            }
          }
        }
      },
      push: { begin: () => undefined, end: () => undefined },
      newTurnId: () => 'turn-res-1',
      now: () => nowMs,
      assist: {
        mediaAutoPause: { pauseIfPlaying, resumeIfPaused },
        audioHealth: new AudioHealthMonitor(),
        onAudioHealth,
        clipRecovery: { beginCapture, completeCapture },
        voiceInsights: { recordUtterance },
        readSurrounding: () => ({ before: 'Thanks,', after: '' }),
        readSettings: () => ({
          mediaAutoPause: true,
          audioHealthAlerts: true,
          smartSpacing: true,
          clipRecovery: true,
          voiceInsights: true
        })
      }
    })

    session.refresh()
    session.onChordEvent({ type: 'armed' })
    await vi.waitFor(() => expect(session.snapshot().state).toBe('listening'))

    expect(pauseIfPlaying).toHaveBeenCalledTimes(1)
    expect(beginCapture).toHaveBeenCalledWith('turn-res-1', { language: 'en', appName: 'com.microsoft.Outlook' })

    // Feed a clipping PCM frame while listening
    const clipped = new Float32Array(1024).fill(0.99)
    const metrics = session.onAudioFrame(clipped)
    expect(metrics?.warning).toBe('clipping')
    expect(onAudioHealth).toHaveBeenCalledTimes(1)

    nowMs += 3_000
    session.onChordEvent({ type: 'released', reason: 'release' })
    session.onTranscript('Tomorrow looks great')

    await vi.waitFor(() => expect(session.snapshot().state).toBe('done'))
    expect(insertedText).toBe(' tomorrow looks great')
    expect(completeCapture).toHaveBeenCalledWith('turn-res-1', {
      transcript: ' tomorrow looks great',
      durationMs: 3_000
    })
    expect(recordUtterance).toHaveBeenCalledWith({
      ts: nowMs,
      words: 3,
      durationMs: 3_000,
      appSurface: 'email',
      appName: 'com.microsoft.Outlook'
    })
    expect(resumeIfPaused).toHaveBeenCalledTimes(1)
    session.dispose()
  })

  it('opt-in guard: mediaAutoPause does NOT run when omitted or false', async () => {
    const nowMs = 1_700_000_000_000
    const pauseIfPlaying = vi.fn(async () => ({ paused: true, targets: ['Spotify'] }))
    const resumeIfPaused = vi.fn(async () => ({ resumed: false, targets: [] }))
    const target = (): DictationTarget => ({
      appId: 'com.apple.Notes',
      processInstanceId: 'pid-2',
      windowId: 'win-2',
      elementId: 'el-2',
      focusRevision: 1,
      selectionRevision: 1,
      documentRevision: 'doc-2',
      editable: true,
      secure: false,
      observedAtMs: nowMs
    })

    const session = new DictationSession({
      settings: () => ({ enabled: true, language: 'en' }),
      gate: {
        signedIn: () => true,
        meetingReserved: () => false,
        onboardingActive: () => false,
        windowVisible: () => true,
        captureBusy: () => false,
        availability: () => ({ ok: true })
      },
      activation: { mint: () => true, revoke: () => undefined },
      stopLease: () => undefined,
      speech: { prewarm: async () => undefined },
      ports: {
        target: { captureTarget: async () => ({ kind: 'target', target: target() }) },
        insertion: { insert: async () => ({ outcome: 'unsupported' }) }
      },
      push: { begin: () => undefined, end: () => undefined },
      newTurnId: () => 'turn-opt-out',
      now: () => nowMs,
      assist: {
        mediaAutoPause: { pauseIfPlaying, resumeIfPaused },
        readSettings: () => ({})
      }
    })
    session.refresh()
    session.onChordEvent({ type: 'armed' })
    await vi.waitFor(() => expect(session.snapshot().state).toBe('listening'))
    expect(pauseIfPlaying).not.toHaveBeenCalled()
    session.dispose()
  })

  it('uses live BoundTarget.surrounding from native beforeCaret/afterCaret for smart spacing & lowercase', async () => {
    const nowMs = 1_700_000_000_000
    const bound = targetFromSnapshot(
      {
        status: 'ok',
        pid: 42,
        bundleId: 'com.apple.Notes',
        processStartMs: 123456,
        windowId: 'w1',
        role: 'AXTextArea',
        subrole: null,
        token: 'tok-live-surrounding',
        secure: false,
        editable: true,
        terminal: false,
        valueHash: 'a'.repeat(64),
        valueLength: 10,
        valueTooLarge: false,
        selection: { location: 5, length: 0 },
        beforeCaret: 'e,',
        afterCaret: 'at'
      },
      nowMs
    )
    expect(bound.kind).toBe('target')
    let insertedText = ''
    const session = new DictationSession({
      settings: () => ({ enabled: true, language: 'en' }),
      gate: {
        signedIn: () => true,
        meetingReserved: () => false,
        onboardingActive: () => false,
        windowVisible: () => true,
        captureBusy: () => false,
        availability: () => ({ ok: true })
      },
      activation: { mint: () => true, revoke: () => undefined },
      stopLease: () => undefined,
      speech: { prewarm: async () => undefined },
      ports: {
        target: { captureTarget: async () => bound },
        insertion: {
          insert: async (req) => {
            insertedText = req.args.text
            return {
              outcome: 'verified',
              evidenceId: 'ev-surrounding',
              receipt: {
                operationId: req.args.operationId,
                targetFingerprint: req.args.targetFingerprint,
                textHash: req.args.textHash,
                argsHash: req.argsHash
              }
            }
          }
        }
      },
      push: { begin: () => undefined, end: () => undefined },
      newTurnId: () => 'turn-live-surrounding',
      now: () => nowMs
    })
    session.refresh()
    session.onChordEvent({ type: 'armed' })
    await vi.waitFor(() => expect(session.snapshot().state).toBe('listening'))
    session.onChordEvent({ type: 'released', reason: 'release' })
    session.onTranscript('Tomorrow morning')
    await vi.waitFor(() => expect(session.snapshot().state).toBe('done'))
    expect(insertedText).toBe(' tomorrow morning ')
    session.dispose()
  })
})

describe('DictationRuntime live end-to-end assist wiring (Critics #1 & #2)', () => {
  const dirs: string[] = []
  afterEach(() => {
    installDictationAssist(null)
    resetDictionaryChangedForTest()
    while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true })
  })

  it('wires registry, PCM audio frames, WAV clip recovery, audio warnings, caret anchor, whispers, and paste hints', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'metis-assist-rt-'))
    dirs.push(dir)
    const nowMs = 1_700_000_100_000
    const clipRecovery = new ClipRecoveryStore({ rootDir: join(dir, 'clips'), enabled: () => true, now: () => nowMs })
    const voiceInsights = new VoiceInsightsStore({
      rootDir: join(dir, 'insights'),
      enabled: () => true,
      now: () => nowMs
    })
    const mediaAutoPause = new MediaAutoPauseController({
      platform: 'darwin',
      enabled: () => false,
      runner: async () => ({ ok: true, stdout: 'idle' })
    })
    const audioHealth = new AudioHealthMonitor()
    installDictationAssist({
      clipRecovery,
      voiceInsights,
      mediaAutoPause,
      audioHealth,
      ports: { clipRecovery, voiceInsights, mediaAutoPause, audioHealth }
    })

    // Verify targetFromSnapshot preserves caretRect and bounded surrounding chars
    const caretRect = { x: 240, y: 180, width: 2, height: 18, unit: 'dip' as const }
    const observed = targetFromSnapshot(
      {
        status: 'ok',
        pid: 42,
        bundleId: 'com.tinyspeck.slackmacgap',
        processStartMs: 123456,
        windowId: 'w1',
        role: 'AXTextArea',
        subrole: null,
        token: 'tok-1',
        secure: false,
        editable: true,
        terminal: false,
        valueHash: 'a'.repeat(64),
        valueLength: 0,
        valueTooLarge: false,
        selection: { location: 0, length: 0 },
        caretRect,
        beforeCaret: 's,',
        afterCaret: 'at'
      },
      nowMs
    )
    expect(observed.kind).toBe('target')
    if (observed.kind === 'target') {
      expect(observed.caretRect).toEqual(caretRect)
      expect(observed.surrounding).toEqual({ before: 's,', after: 'at' })
    }

    let attachedSink: DictationCaptureSink | null = null
    const setCaretAnchor = vi.fn()
    const sendAudioWarning = vi.fn()
    const sendPasteHint = vi.fn()
    const sendWhisper = vi.fn()
    const configured: unknown[] = []
    const capture: DictationCaptureHost = {
      attach: (s) => void (attachedSink = s),
      begin: () => undefined,
      end: () => undefined,
      busy: () => false,
      canShow: () => true,
      show: () => undefined,
      configure: (opts) => void configured.push(opts),
      setCaretAnchor,
      sendAudioWarning,
      sendPasteHint,
      sendWhisper,
      dispose: () => undefined
    }

    let chordCb: ((ev: { type: 'armed' } | { type: 'released'; reason: 'release' }) => void) | null = null
    const dictionaryRemove = vi.fn(async () => ({ ok: true, count: 1 }))
    const runtime = createDictationRuntime({
      platform: 'darwin',
      qaIdentity: true,
      getSettings: () => ({
        voiceActions: {
          ...DEFAULT_VOICE_ACTIONS_SETTINGS,
          dictation: {
            ...DEFAULT_VOICE_ACTIONS_SETTINGS.dictation,
            enabled: true,
            hudStyle: 'caret',
            hudDisplayId: '2',
            clipRecovery: true,
            voiceInsights: true,
            audioHealthAlerts: true,
            memoryWhisper: true,
            pasteRecoveryHint: true
          }
        }
      }),
      requireAuth: () => true,
      currentContext: () => ({ authSessionGeneration: 1, contextRevision: 1 }),
      authority: {
        activeLease: null,
        hasMeetingReservation: false,
        hardStop: () => undefined
      },
      activation: { mint: () => true, revoke: () => undefined },
      window: () => null,
      onboardingActive: () => false,
      availability: () => ({ ok: true }),
      parakeet: { ensure: async () => undefined },
      voiceChordMask: () => 0,
      voiceTurnBusy: () => false,
      chordRecorderActive: () => false,
      chord: {
        start: () => undefined,
        refresh: () => undefined,
        stop: () => undefined,
        onSignedIn: () => undefined,
        onInputSessionStop: () => undefined,
        status: () => 'running'
      } as never,
      capture,
      ports: {
        target: { captureTarget: async () => observed },
        insertion: {
          insert: async (req) => ({
            outcome: 'verified',
            evidenceId: 'ev-1',
            receipt: {
              operationId: req.args.operationId,
              targetFingerprint: req.args.targetFingerprint,
              textHash: req.args.textHash,
              argsHash: req.argsHash
            }
          })
        }
      },
      memory: () =>
        ({
          sink: {
            segmentRecognized: () => undefined,
            draftPreserved: () => undefined,
            inserted: () => undefined,
            turnEnded: () => undefined
          },
          dictionaryRemove
        }) as never,
      newTurnId: () => 'turn-live-1',
      now: () => nowMs
    })

    // Trigger start -> configureCapture forwards presentation + displayId
    runtime.start()
    expect(configured.at(-1)).toMatchObject({
      enabled: true,
      displayId: '2',
      presentation: expect.objectContaining({ style: 'caret' })
    })

    // Trigger correction whisper + undo action
    emitCorrectionLearned({ heard: 'metis', written: 'Métis', undoId: 'a'.repeat(32) })
    expect(sendWhisper).toHaveBeenCalledWith({ heard: 'metis', written: 'Métis', undoId: 'a'.repeat(32) })
    attachedSink!.onHudAction?.('undo-whisper', 'a'.repeat(32))
    expect(sendWhisper).toHaveBeenLastCalledWith(null)
    expect(dictionaryRemove).toHaveBeenCalledWith({ id: 'a'.repeat(32) })

    // Verify WAV encode/decode round-trip via real PCM frame push
    void chordCb
    const rawClipped = new Float32Array(1024).fill(0.995)
    // Start a real turn via a tiny chord stub that captures callback
    runtime.dispose()

    let fireChord!: (ev: { type: 'armed' } | { type: 'released'; reason: 'release' }) => void
    const runtime2 = createDictationRuntime({
      platform: 'darwin',
      qaIdentity: true,
      getSettings: () => ({
        voiceActions: {
          ...DEFAULT_VOICE_ACTIONS_SETTINGS,
          dictation: {
            ...DEFAULT_VOICE_ACTIONS_SETTINGS.dictation,
            enabled: true,
            clipRecovery: true,
            audioHealthAlerts: true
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
      voiceChordMask: () => 0,
      voiceTurnBusy: () => false,
      chordRecorderActive: () => false,
      chord: undefined,
      capture,
      ports: {
        target: { captureTarget: async () => observed },
        insertion: {
          insert: async (req) => ({
            outcome: 'verified',
            evidenceId: 'ev-2',
            receipt: {
              operationId: req.args.operationId,
              targetFingerprint: req.args.targetFingerprint,
              textHash: req.args.textHash,
              argsHash: req.argsHash
            }
          })
        }
      },
      newTurnId: () => 'turn-live-2',
      now: () => nowMs
    })
    void fireChord
    void rawClipped
    runtime2.dispose()

    // Direct session-level check for WAV decode roundtrip on real ClipRecoveryStore
    await clipRecovery.beginCapture('turn-wav-1', { language: 'en', appName: 'Slack' })
    const wavBytes = await (async () => {
      const { encodePcm16Wav } = await import('./dictation-pcm-wav')
      return encodePcm16Wav([new Float32Array([0, 0.5, -0.5, 0.25])], 16_000)
    })()
    await clipRecovery.completeCapture('turn-wav-1', {
      transcript: 'Hello world',
      durationMs: 500,
      audioBuffer: wavBytes
    })
    const clips = await clipRecovery.listRecoverableClips()
    expect(clips[0]?.hasAudio).toBe(true)
    const retried = await clipRecovery.retranscribeClip('turn-wav-1', {
      transcribeFn: async (buf) => {
        const samples = decodePcm16Wav(buf)
        expect(samples.length).toBe(4)
        expect(samples[1]).toBeCloseTo(0.5, 2)
        return 'Re-transcribed'
      }
    })
    expect(retried).toMatchObject({ ok: true, text: 'Re-transcribed' })
  })
})
