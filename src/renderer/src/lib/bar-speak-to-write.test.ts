import { describe, expect, it, vi } from 'vitest'
import {
  BAR_SPEAK_MAX_SAMPLES,
  BAR_SPEAK_TARGET_SAMPLE_RATE,
  appendSpokenText,
  createBarSpeakToWriteController,
  downsampleTo16kMono,
  extractSpeakFeedText,
  type BarSpeakAudioContext,
  type BarSpeakMediaStream,
  type BarSpeakScriptProcessorNode,
  type BarSpeakToWriteState
} from './bar-speak-to-write'

function createFakeAudioEnv(sampleRate = 48_000) {
  const trackStop = vi.fn()
  const stream: BarSpeakMediaStream = {
    getTracks: () => [{ stop: trackStop }]
  }
  const sourceConnect = vi.fn()
  const sourceDisconnect = vi.fn()
  const procConnect = vi.fn()
  const procDisconnect = vi.fn()
  const ctxClose = vi.fn(async () => undefined)
  let processor: BarSpeakScriptProcessorNode | null = null

  const ctx: BarSpeakAudioContext = {
    sampleRate,
    destination: { kind: 'destination' },
    createMediaStreamSource: vi.fn(() => ({
      connect: sourceConnect,
      disconnect: sourceDisconnect
    })),
    createScriptProcessor: vi.fn(() => {
      processor = {
        connect: procConnect,
        disconnect: procDisconnect,
        onaudioprocess: null
      }
      return processor
    }),
    close: ctxClose
  }

  const pushChunk = (samples: Float32Array): void => {
    processor?.onaudioprocess?.({
      inputBuffer: {
        getChannelData: () => samples
      }
    })
  }

  return {
    stream,
    ctx,
    trackStop,
    ctxClose,
    sourceDisconnect,
    procDisconnect,
    pushChunk
  }
}

describe('appendSpokenText', () => {
  it('returns existing text unchanged when spoken text is empty or whitespace', () => {
    expect(appendSpokenText('hello', '')).toBe('hello')
    expect(appendSpokenText('hello', '   \n\t  ')).toBe('hello')
    expect(appendSpokenText('', '   ')).toBe('')
  })

  it('sets trimmed spoken text when existing input is empty', () => {
    expect(appendSpokenText('', '  summarize this meeting  ')).toBe('summarize this meeting')
  })

  it('joins with a single space unless existing already ends in whitespace', () => {
    expect(appendSpokenText('Draft an email', 'about Q4')).toBe('Draft an email about Q4')
    expect(appendSpokenText('Draft an email ', 'about Q4')).toBe('Draft an email about Q4')
    expect(appendSpokenText('Line one\n', '  Line two  ')).toBe('Line one\nLine two')
  })
})

describe('downsampleTo16kMono', () => {
  it('returns empty output for empty input or invalid sample rate', () => {
    expect(downsampleTo16kMono(new Float32Array(0), 48_000).length).toBe(0)
    expect(downsampleTo16kMono(new Float32Array([0.1, 0.2]), 0).length).toBe(0)
    expect(downsampleTo16kMono(new Float32Array([0.1, 0.2]), Number.NaN).length).toBe(0)
  })

  it('linearly interpolates 48 kHz down to 16 kHz', () => {
    // Ramp 0..1 across 4800 samples at 48 kHz -> 1600 samples at 16 kHz
    const input = new Float32Array(4800)
    for (let i = 0; i < input.length; i += 1) input[i] = i / input.length
    const out = downsampleTo16kMono(input, 48_000)
    expect(out.length).toBe(1600)
    expect(out[0]).toBeCloseTo(0, 5)
    expect(out[800]).toBeCloseTo(0.5, 3)
  })

  it('caps output at 30 seconds of 16 kHz audio', () => {
    const fortySecondsAt16k = new Float32Array(BAR_SPEAK_TARGET_SAMPLE_RATE * 40)
    expect(downsampleTo16kMono(fortySecondsAt16k, 16_000).length).toBe(BAR_SPEAK_MAX_SAMPLES)

    const fortySecondsAt48k = new Float32Array(48_000 * 40)
    expect(downsampleTo16kMono(fortySecondsAt48k, 48_000).length).toBe(BAR_SPEAK_MAX_SAMPLES)
  })
})

describe('extractSpeakFeedText', () => {
  it('extracts trimmed text from string and object replies', () => {
    expect(extractSpeakFeedText('  hello world  ')).toBe('hello world')
    expect(extractSpeakFeedText({ text: '  object reply ' })).toBe('object reply')
    expect(extractSpeakFeedText({ text: '   ' })).toBe('')
    expect(extractSpeakFeedText(null)).toBe('')
    expect(extractSpeakFeedText(undefined)).toBe('')
  })
})

describe('createBarSpeakToWriteController', () => {
  it('captures mic audio, stops tracks and AudioContext on stop, and transcribes via parakeetFeed', async () => {
    const env = createFakeAudioEnv(48_000)
    const states: BarSpeakToWriteState[] = []
    const transcripts: string[] = []
    const parakeetFeed = vi.fn(async () => ({ text: '  send the follow up  ' }))
    const appleSpeechFeed = vi.fn(async () => ({ text: 'apple reply' }))

    const ctrl = createBarSpeakToWriteController({
      getAsrBackend: () => 'parakeet',
      getLanguage: () => 'fr',
      getUserMedia: vi.fn(async () => env.stream),
      createAudioContext: () => env.ctx,
      parakeetFeed,
      appleSpeechFeed,
      onStateChange: (s) => states.push(s),
      onTranscript: (t) => transcripts.push(t),
      now: () => 12345
    })

    await ctrl.toggle()
    expect(ctrl.getState()).toBe('listening')
    expect(states).toEqual(['listening'])

    env.pushChunk(new Float32Array(4800).fill(0.25))

    await ctrl.toggle()
    expect(env.trackStop).toHaveBeenCalledTimes(1)
    expect(env.ctxClose).toHaveBeenCalledTimes(1)
    expect(env.sourceDisconnect).toHaveBeenCalledTimes(1)
    expect(env.procDisconnect).toHaveBeenCalledTimes(1)
    expect(parakeetFeed).toHaveBeenCalledTimes(1)
    expect(appleSpeechFeed).not.toHaveBeenCalled()

    const [samples, speaker, startedAt, partial, language] = parakeetFeed.mock.calls[0]
    expect(samples).toBeInstanceOf(Float32Array)
    expect(samples.length).toBe(1600)
    expect(speaker).toBe('you')
    expect(startedAt).toBe(12345)
    expect(partial).toBe(false)
    expect(language).toBe('fr')

    expect(transcripts).toEqual(['send the follow up'])
    expect(states).toEqual(['listening', 'transcribing', 'idle'])
    expect(ctrl.getState()).toBe('idle')
  })

  it('routes to appleSpeechFeed when asrBackend is apple or apple-speech', async () => {
    for (const backend of ['apple', 'apple-speech']) {
      const env = createFakeAudioEnv(16_000)
      const transcripts: string[] = []
      const parakeetFeed = vi.fn(async () => 'parakeet')
      const appleSpeechFeed = vi.fn(async () => 'dictated with apple')

      const ctrl = createBarSpeakToWriteController({
        getAsrBackend: () => backend,
        getUserMedia: vi.fn(async () => env.stream),
        createAudioContext: () => env.ctx,
        parakeetFeed,
        appleSpeechFeed,
        onStateChange: () => undefined,
        onTranscript: (t) => transcripts.push(t),
        now: () => 999
      })

      await ctrl.start()
      env.pushChunk(new Float32Array(1600).fill(0.1))
      await ctrl.stop()

      expect(appleSpeechFeed).toHaveBeenCalledTimes(1)
      expect(parakeetFeed).not.toHaveBeenCalled()
      expect(appleSpeechFeed.mock.calls[0][1]).toBe('you')
      expect(appleSpeechFeed.mock.calls[0][3]).toBe(false)
      expect(transcripts).toEqual(['dictated with apple'])
    }
  })

  it('auto-stops at maxDurationMs and releases mic immediately', async () => {
    vi.useFakeTimers()
    try {
      const env = createFakeAudioEnv(16_000)
      const transcripts: string[] = []
      const parakeetFeed = vi.fn(async () => ({ text: 'auto stopped' }))

      const ctrl = createBarSpeakToWriteController({
        getUserMedia: vi.fn(async () => env.stream),
        createAudioContext: () => env.ctx,
        parakeetFeed,
        onStateChange: () => undefined,
        onTranscript: (t) => transcripts.push(t),
        maxDurationMs: 30_000
      })

      await ctrl.start()
      env.pushChunk(new Float32Array(800).fill(0.2))
      expect(ctrl.getState()).toBe('listening')

      await vi.advanceTimersByTimeAsync(30_000)
      expect(env.trackStop).toHaveBeenCalledTimes(1)
      expect(env.ctxClose).toHaveBeenCalledTimes(1)
      expect(transcripts).toEqual(['auto stopped'])
      expect(ctrl.getState()).toBe('idle')
    } finally {
      vi.useRealTimers()
    }
  })

  it('releases tracks if cancelled while getUserMedia is still pending', async () => {
    const env = createFakeAudioEnv(16_000)
    let resolveMedia!: (s: BarSpeakMediaStream) => void
    const pendingMedia = new Promise<BarSpeakMediaStream>((resolve) => {
      resolveMedia = resolve
    })
    const states: BarSpeakToWriteState[] = []

    const ctrl = createBarSpeakToWriteController({
      getUserMedia: () => pendingMedia,
      createAudioContext: () => env.ctx,
      parakeetFeed: vi.fn(async () => 'never'),
      onStateChange: (s) => states.push(s),
      onTranscript: vi.fn()
    })

    const startPromise = ctrl.start()
    ctrl.cancel()
    resolveMedia(env.stream)
    await startPromise

    expect(env.trackStop).toHaveBeenCalledTimes(1)
    expect(ctrl.getState()).toBe('idle')
    expect(states).toEqual([])
  })

  it('reports brief error and resets to idle when mic permission fails or transcript is empty', async () => {
    vi.useFakeTimers()
    try {
      const states: Array<{ s: BarSpeakToWriteState; msg?: string | null }> = []
      const ctrl = createBarSpeakToWriteController({
        getUserMedia: vi.fn(async () => {
          throw new Error('NotAllowedError')
        }),
        onStateChange: (s, msg) => states.push({ s, msg }),
        onTranscript: vi.fn(),
        errorResetMs: 1000
      })

      await ctrl.start()
      expect(ctrl.getState()).toBe('error')
      expect(states[0]?.msg).toContain('Microphone unavailable')

      await vi.advanceTimersByTimeAsync(1000)
      expect(ctrl.getState()).toBe('idle')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('createBarSpeakToWriteController engine routing (Grok W5 review)', () => {
  const speak = async (deps: Partial<Parameters<typeof createBarSpeakToWriteController>[0]>) => {
    const env = createFakeAudioEnv(16_000)
    const onTranscript = vi.fn()
    const controller = createBarSpeakToWriteController({
      getUserMedia: async () => env.stream,
      createAudioContext: () => env.ctx,
      onStateChange: () => undefined,
      onTranscript,
      ...deps
    })
    await controller.start()
    env.pushChunk(new Float32Array(1600).fill(0.1))
    await controller.stop()
    return { env, onTranscript }
  }

  it('a whisper engine transcribes with whisperSherpaFeed and never calls parakeetFeed', async () => {
    const whisperSherpaFeed = vi.fn(async () => ({ text: 'whisper words' }))
    const parakeetFeed = vi.fn(async () => 'parakeet words')
    const { onTranscript } = await speak({ getAsrBackend: () => 'whisper', whisperSherpaFeed, parakeetFeed })
    expect(whisperSherpaFeed).toHaveBeenCalledOnce()
    expect(parakeetFeed).not.toHaveBeenCalled()
    expect(onTranscript).toHaveBeenCalledWith('whisper words')
  })

  it('does NOT fall back to Parakeet when an installed Whisper tier returns silence ({ text: "" })', async () => {
    const whisperSherpaFeed = vi.fn(async () => ({ text: '' }))
    const parakeetFeed = vi.fn(async () => 'parakeet words')
    const { onTranscript } = await speak({ getAsrBackend: () => 'whisper', whisperSherpaFeed, parakeetFeed })
    expect(whisperSherpaFeed).toHaveBeenCalledOnce()
    expect(parakeetFeed).not.toHaveBeenCalled()
    expect(onTranscript).not.toHaveBeenCalled()
  })

  it('falls back to Parakeet when no Whisper tier is installed yet (empty reply)', async () => {
    const whisperSherpaFeed = vi.fn(async () => '')
    const parakeetFeed = vi.fn(async () => 'parakeet words')
    const { onTranscript } = await speak({ getAsrBackend: () => 'whisper', whisperSherpaFeed, parakeetFeed })
    expect(parakeetFeed).toHaveBeenCalledOnce()
    expect(onTranscript).toHaveBeenCalledWith('parakeet words')
  })

  it('a parakeet engine never calls whisperSherpaFeed', async () => {
    const whisperSherpaFeed = vi.fn(async () => 'nope')
    const parakeetFeed = vi.fn(async () => 'parakeet words')
    await speak({ getAsrBackend: () => 'parakeet', whisperSherpaFeed, parakeetFeed })
    expect(whisperSherpaFeed).not.toHaveBeenCalled()
  })

  it('routes the processor through a muted gain node so the mic is never played back', async () => {
    const env = createFakeAudioEnv(16_000)
    const gain = { gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() }
    const ctx = { ...env.ctx, createGain: vi.fn(() => gain) }
    const controller = createBarSpeakToWriteController({
      getUserMedia: async () => env.stream,
      createAudioContext: () => ctx,
      onStateChange: () => undefined,
      onTranscript: () => undefined,
      parakeetFeed: async () => 'x'
    })
    await controller.start()
    expect(gain.gain.value).toBe(0)
    expect(gain.connect).toHaveBeenCalledWith(env.ctx.destination)
    controller.cancel()
    expect(gain.disconnect).toHaveBeenCalled()
    expect(env.trackStop).toHaveBeenCalled()
  })

  it('resumes a suspended AudioContext and falls back to default mic when a saved micDeviceId is disconnected', async () => {
    const env = createFakeAudioEnv(16_000)
    const resume = vi.fn(async () => undefined)
    const ctx = { ...env.ctx, state: 'suspended', resume }
    const getUserMedia = vi
      .fn()
      .mockRejectedValueOnce(new Error('OverconstrainedError'))
      .mockResolvedValueOnce(env.stream)
    const onTranscript = vi.fn()
    const controller = createBarSpeakToWriteController({
      getMicDeviceId: () => 'missing-bt-headset',
      getUserMedia,
      createAudioContext: () => ctx,
      appleSpeechFeed: async () => 'hello from default mic',
      onStateChange: () => undefined,
      onTranscript
    })
    await controller.start()
    expect(getUserMedia).toHaveBeenCalledTimes(2)
    expect(resume).toHaveBeenCalledOnce()
    env.pushChunk(new Float32Array(1600).fill(0.2))
    await controller.stop()
    expect(onTranscript).toHaveBeenCalledWith('hello from default mic')
  })

  it('automatically fails over from empty lean-build parakeetFeed to appleSpeechFeed', async () => {
    const env = createFakeAudioEnv(16_000)
    const parakeetFeed = vi.fn(async () => '')
    const appleSpeechFeed = vi.fn(async () => ({ text: 'summarize the Q4 pipeline' }))
    const onTranscript = vi.fn()
    const controller = createBarSpeakToWriteController({
      getAsrBackend: () => 'parakeet',
      getUserMedia: async () => env.stream,
      createAudioContext: () => env.ctx,
      parakeetFeed,
      appleSpeechFeed,
      onStateChange: () => undefined,
      onTranscript
    })
    await controller.start()
    env.pushChunk(new Float32Array(1600).fill(0.2))
    const text = await controller.stop()
    expect(parakeetFeed).toHaveBeenCalledOnce()
    expect(appleSpeechFeed).toHaveBeenCalledOnce()
    expect(text).toBe('summarize the Q4 pipeline')
    expect(onTranscript).toHaveBeenCalledWith('summarize the Q4 pipeline')
  })

  it('cancels startup on a second toggle() click while getUserMedia is still opening and stops the stream', async () => {
    const env = createFakeAudioEnv(16_000)
    let resolveGum!: (s: typeof env.stream) => void
    const getUserMedia = vi.fn(
      () =>
        new Promise<typeof env.stream>((resolve) => {
          resolveGum = resolve
        })
    )
    const states: BarSpeakToWriteState[] = []
    const controller = createBarSpeakToWriteController({
      getUserMedia,
      createAudioContext: () => env.ctx,
      onStateChange: (s) => states.push(s),
      onTranscript: vi.fn()
    })

    const firstToggle = controller.toggle()
    // Second click while mic/Bluetooth is still opening must cancel instead of re-arming.
    await controller.toggle()
    resolveGum(env.stream)
    await firstToggle

    expect(getUserMedia).toHaveBeenCalledTimes(1)
    expect(env.trackStop).toHaveBeenCalledTimes(1)
    expect(controller.getState()).toBe('idle')
    expect(states).not.toContain('listening')
  })

  it('acquires an interactive mic admission lease, releases it on stop, and tears down cleanly on revoke', async () => {
    const env = createFakeAudioEnv(16_000)
    const release = vi.fn(async () => undefined)
    let revokeCb: (() => void) | null = null
    const acquireMic = vi.fn(async () => ({
      stream: env.stream,
      admission: {
        revoked: false,
        release,
        onRevoke: (cb: () => void) => {
          revokeCb = cb
          return () => {
            revokeCb = null
          }
        }
      }
    }))
    const controller = createBarSpeakToWriteController({
      acquireMic,
      createAudioContext: () => env.ctx,
      parakeetFeed: vi.fn(async () => 'lease verified'),
      onStateChange: () => undefined,
      onTranscript: vi.fn()
    })

    await controller.start()
    expect(acquireMic).toHaveBeenCalledTimes(1)
    expect(controller.getState()).toBe('listening')
    env.pushChunk(new Float32Array(1600).fill(0.2))
    await controller.stop()
    expect(release).toHaveBeenCalledTimes(1)

    // Start again and simulate OS/main revocation -> must release & return to idle.
    await controller.start()
    expect(controller.getState()).toBe('listening')
    revokeCb?.()
    expect(controller.getState()).toBe('idle')
    expect(release).toHaveBeenCalledTimes(2)
  })

  it('self-heals when initial mic acquisition fails by requesting OS microphone permission once and retrying', async () => {
    const env = createFakeAudioEnv(16_000)
    const release = vi.fn(async () => undefined)
    let calls = 0
    const acquireMic = vi.fn(async () => {
      calls += 1
      if (calls <= 2) throw new Error('NotAllowedError')
      return { stream: env.stream, admission: { revoked: false, release, onRevoke: () => () => {} } }
    })
    const requestMicPermission = vi.fn(async () => ({ microphone: 'granted' }))
    const controller = createBarSpeakToWriteController({
      acquireMic,
      requestMicPermission,
      createAudioContext: () => env.ctx,
      onStateChange: () => undefined,
      onTranscript: vi.fn()
    })

    await controller.start()
    expect(requestMicPermission).toHaveBeenCalledTimes(1)
    expect(acquireMic).toHaveBeenCalledTimes(3)
    expect(controller.getState()).toBe('listening')
    controller.dispose()
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('recovers cleanly when lease is revoked during AudioContext resume and does not wedge starting state', async () => {
    const env = createFakeAudioEnv(16_000)
    const release = vi.fn(async () => undefined)
    let firstAttempt = true
    const admissionObj = { revoked: false, release, onRevoke: () => () => {} }
    const acquireMic = vi.fn(async () => {
      if (firstAttempt) {
        firstAttempt = false
        return { stream: env.stream, admission: admissionObj }
      }
      return { stream: env.stream, admission: { revoked: false, release, onRevoke: () => () => {} } }
    })
    const ctxWithRevokeDuringResume = {
      ...env.ctx,
      state: 'suspended' as const,
      resume: vi.fn(async () => {
        admissionObj.revoked = true
      })
    }
    const controller = createBarSpeakToWriteController({
      acquireMic,
      createAudioContext: () => ctxWithRevokeDuringResume,
      onStateChange: () => undefined,
      onTranscript: vi.fn()
    })

    // First start sees revocation during resume -> must close ctx, clear starting, NOT wedge button.
    await controller.start()
    expect(controller.getState()).toBe('idle')
    expect(env.ctx.close).toHaveBeenCalledTimes(1)

    // Second start must proceed cleanly instead of hitting wedged `starting = true`.
    ctxWithRevokeDuringResume.resume.mockImplementationOnce(async () => undefined)
    await controller.start()
    expect(controller.getState()).toBe('listening')
    controller.dispose()
  })

  it('surfaces clear non-permission message on meeting_reserved/busy and closes AudioContext on setup throw', async () => {
    const errors: Array<string | null> = []
    const requestMicPermission = vi.fn(async () => ({ microphone: 'granted' }))
    const busyController = createBarSpeakToWriteController({
      acquireMic: vi.fn(async () => {
        throw new Error('Microphone admission denied: meeting_reserved')
      }),
      requestMicPermission,
      onStateChange: (_s, err) => errors.push(err),
      onTranscript: vi.fn()
    })

    await busyController.start()
    expect(requestMicPermission).not.toHaveBeenCalled()
    expect(errors.at(-1)).toBe('Microphone is in use by your live meeting.')
    busyController.dispose()

    const env = createFakeAudioEnv(16_000)
    const failingCtx = {
      ...env.ctx,
      createScriptProcessor: vi.fn(() => {
        throw new Error('audio graph failed')
      })
    }
    const leakController = createBarSpeakToWriteController({
      acquireMic: vi.fn(async () => ({
        stream: env.stream,
        admission: { revoked: false, release: vi.fn(async () => undefined), onRevoke: () => () => {} }
      })),
      createAudioContext: () => failingCtx,
      onStateChange: () => undefined,
      onTranscript: vi.fn()
    })
    await leakController.start()
    expect(env.ctx.close).toHaveBeenCalledTimes(1)
    leakController.dispose()
  })

  it('streams recognized words live while speaking and commits instantly on stop without a loading stall', async () => {
    const env = createFakeAudioEnv(16_000)
    const states: BarSpeakToWriteState[] = []
    const partials: string[] = []
    const finals: string[] = []
    const scheduled: Array<() => void> = []
    const parakeetFeed = vi.fn(async (_samples, _speaker, _startedAt, partial) => ({
      text: partial ? 'Draft the Q4 update' : 'Draft the Q4 update.'
    }))

    const controller = createBarSpeakToWriteController({
      getUserMedia: vi.fn(async () => env.stream),
      createAudioContext: () => env.ctx,
      parakeetFeed,
      onStateChange: (s) => states.push(s),
      onPartialTranscript: (t) => partials.push(t),
      onTranscript: (t) => finals.push(t),
      partialIntervalMs: 300,
      setTimer: (fn) => {
        scheduled.push(fn)
        return scheduled.length as unknown as ReturnType<typeof setTimeout>
      },
      clearTimer: vi.fn()
    })

    await controller.start()
    env.pushChunk(new Float32Array(8000).fill(0.15))
    // Fire the first scheduled partial timer (index 0) while still listening.
    scheduled[0]?.()
    await vi.waitFor(() => expect(partials).toEqual(['Draft the Q4 update']))
    expect(parakeetFeed).toHaveBeenCalledWith(expect.any(Float32Array), 'you', expect.any(Number), true, undefined)

    // Stop immediately with no extra tail audio: should commit live text straight to idle with zero transcribing wait.
    const result = await controller.stop()
    expect(result).toBe('Draft the Q4 update')
    expect(finals).toEqual(['Draft the Q4 update'])
    expect(states).toEqual(['listening', 'idle'])
    expect(states).not.toContain('transcribing')
    controller.dispose()
  })

  it('hands a live preview cut off by stop, or one that takes too long, to no other speech model', async () => {
    vi.useFakeTimers()
    try {
      const env = createFakeAudioEnv(16_000)
      const partials: string[] = []
      // The chosen model never answers a preview in time; it answers the final request.
      const cohereSherpaFeed = vi.fn((_samples, _speaker, _startedAt, partial) =>
        partial ? new Promise<string>(() => undefined) : Promise.resolve('Draft the Q4 update.')
      )
      const others = { whisperSherpaFeed: vi.fn(async () => 'x'), parakeetFeed: vi.fn(async () => 'x') }
      const controller = createBarSpeakToWriteController({
        getUserMedia: vi.fn(async () => env.stream),
        createAudioContext: () => env.ctx,
        getAsrBackend: () => 'cohere',
        cohereSherpaFeed,
        ...others,
        onStateChange: () => undefined,
        onPartialTranscript: (t) => partials.push(t),
        onTranscript: () => undefined,
        partialIntervalMs: 300
      })
      const previews = (): number => cohereSherpaFeed.mock.calls.filter((call) => call[3] === true).length

      await controller.start()
      env.pushChunk(new Float32Array(8000).fill(0.15))
      await vi.advanceTimersByTimeAsync(300)
      expect(previews()).toBe(1)
      // The first preview takes longer than its limit; the next one starts with more speech.
      env.pushChunk(new Float32Array(8000).fill(0.15))
      await vi.advanceTimersByTimeAsync(8_300)
      expect(previews()).toBe(2)
      expect(others.whisperSherpaFeed).not.toHaveBeenCalled()

      env.pushChunk(new Float32Array(8000).fill(0.15))
      expect(await controller.stop()).toBe('Draft the Q4 update.')
      expect(others.whisperSherpaFeed).not.toHaveBeenCalled()
      expect(others.parakeetFeed).not.toHaveBeenCalled()
      expect(partials).toEqual([])
      controller.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('emits idle before onTranscript so re-entrant stop() never triggers a bogus error', async () => {
    const env = createFakeAudioEnv(16_000)
    const states: Array<{ s: BarSpeakToWriteState; msg?: string | null }> = []
    let ctrl!: ReturnType<typeof createBarSpeakToWriteController>
    ctrl = createBarSpeakToWriteController({
      getUserMedia: vi.fn(async () => env.stream),
      createAudioContext: () => env.ctx,
      parakeetFeed: vi.fn(async () => ({ text: 'Hello world' })),
      onStateChange: (s, msg) => states.push({ s, msg }),
      onTranscript: () => {
        expect(ctrl.getState()).toBe('idle')
        void ctrl.stop()
      }
    })
    await ctrl.start()
    env.pushChunk(new Float32Array(1600).fill(0.2))
    await ctrl.stop()
    expect(states.some((e) => e.s === 'error')).toBe(false)
    expect(ctrl.getState()).toBe('idle')
    ctrl.dispose()
  })

  it('invokes onTranscript before onStateChange(idle) after streaming partials so BarContainer never duplicates text', async () => {
    for (const extraTailSamples of [0, 8000]) {
      const env = createFakeAudioEnv(16_000)
      const events: string[] = []
      const scheduled: Array<() => void> = []
      let latestInput = ''
      let speakBaseInput: string | null = null

      const parakeetFeed = vi.fn(async () => ({ text: 'hello world' }))
      const ctrl = createBarSpeakToWriteController({
        getUserMedia: vi.fn(async () => env.stream),
        createAudioContext: () => env.ctx,
        parakeetFeed,
        onStateChange: (s) => {
          events.push(`state:${s}`)
          if (s === 'listening') {
            speakBaseInput = latestInput
          } else if (s === 'idle' || s === 'error') {
            speakBaseInput = null
          }
        },
        onPartialTranscript: (liveText) => {
          events.push(`partial:${liveText}`)
          const base = speakBaseInput ?? latestInput
          latestInput = appendSpokenText(base, liveText)
        },
        onTranscript: (finalText) => {
          events.push(`transcript:${finalText}`)
          const base = speakBaseInput ?? latestInput
          latestInput = appendSpokenText(base, finalText)
          speakBaseInput = null
        },
        partialIntervalMs: 300,
        setTimer: (fn) => {
          scheduled.push(fn)
          return scheduled.length as unknown as ReturnType<typeof setTimeout>
        },
        clearTimer: vi.fn()
      })

      await ctrl.start()
      env.pushChunk(new Float32Array(8000).fill(0.15))
      scheduled[0]?.()
      await vi.waitFor(() => expect(latestInput).toBe('hello world'))
      if (extraTailSamples > 0) {
        env.pushChunk(new Float32Array(extraTailSamples).fill(0.15))
      }

      await ctrl.stop()
      expect(latestInput).toBe('hello world')
      expect(events.indexOf('transcript:hello world')).toBeGreaterThan(-1)
      expect(events.indexOf('state:idle')).toBeGreaterThan(events.indexOf('transcript:hello world'))
      ctrl.dispose()
    }
  })

  it('cancels injected retry timers cleanly on dispose during transient acquisition failure', async () => {
    const clearTimer = vi.fn()
    let scheduledRetry: (() => void) | null = null
    const ctrl = createBarSpeakToWriteController({
      acquireMic: vi.fn(async () => {
        throw new Error('Microphone admission ended during capture startup.')
      }),
      onStateChange: () => undefined,
      onTranscript: vi.fn(),
      setTimer: (fn) => {
        scheduledRetry = fn
        return 42 as unknown as ReturnType<typeof setTimeout>
      },
      clearTimer
    })
    const pending = ctrl.start()
    await Promise.resolve()
    await Promise.resolve()
    expect(scheduledRetry).not.toBeNull()
    ctrl.dispose()
    await pending
    expect(clearTimer).toHaveBeenCalledWith(42)
  })

  it('bounds final engine.run() with a 15s timeout and allows toggle() to cancel while transcribing', async () => {
    vi.useFakeTimers()
    try {
      const env = createFakeAudioEnv(16_000)
      const states: BarSpeakToWriteState[] = []
      const neverResolving = vi.fn(() => new Promise<string>(() => undefined))

      const ctrl = createBarSpeakToWriteController({
        getUserMedia: vi.fn(async () => env.stream),
        createAudioContext: () => env.ctx,
        parakeetFeed: neverResolving,
        onStateChange: (s) => states.push(s),
        onTranscript: vi.fn(),
        errorResetMs: 1000
      })

      await ctrl.start()
      env.pushChunk(new Float32Array(1600).fill(0.2))
      const stopPromise = ctrl.stop()
      expect(ctrl.getState()).toBe('transcribing')

      await vi.advanceTimersByTimeAsync(15_000)
      expect(await stopPromise).toBe('')
      expect(ctrl.getState()).toBe('error')

      await vi.advanceTimersByTimeAsync(1000)
      expect(ctrl.getState()).toBe('idle')

      // Now verify toggle() cancels cleanly while transcribing.
      await ctrl.start()
      env.pushChunk(new Float32Array(1600).fill(0.2))
      const secondStop = ctrl.stop()
      expect(ctrl.getState()).toBe('transcribing')
      await ctrl.toggle()
      expect(await secondStop).toBe('')
      expect(ctrl.getState()).toBe('idle')
      ctrl.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('handles AudioContext.close() rejection without unhandled promise errors', async () => {
    const env = createFakeAudioEnv(16_000)
    const rejectingCtx: BarSpeakAudioContext = {
      ...env.ctx,
      close: vi.fn(() => Promise.reject(new Error('already closed')))
    }
    const ctrl = createBarSpeakToWriteController({
      getUserMedia: vi.fn(async () => env.stream),
      createAudioContext: () => rejectingCtx,
      parakeetFeed: vi.fn(async () => 'ok'),
      onStateChange: () => undefined,
      onTranscript: vi.fn()
    })
    await ctrl.start()
    env.pushChunk(new Float32Array(1600).fill(0.2))
    await expect(ctrl.stop()).resolves.toBe('ok')
    expect(rejectingCtx.close).toHaveBeenCalledTimes(1)
    ctrl.dispose()
  })
})
