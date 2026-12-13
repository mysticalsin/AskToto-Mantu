/**
 * Module boundary for the reducer-based useListen split.
 * Pins moved text at the same strength as the monolith, and the factory behaviour that must survive extraction.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { detectLanguages } from '@shared/lang-id'
import { readModuleSource } from '../../../test-helpers/module-source'
import { tentativeLanguageMessage } from './listen-language-probe'
import { initialListenSession, isListenSessionLive, listenPhaseReducer } from './listen-phase-reducer'
import { createListenBrokerTransport } from './listen-broker-transport'
import { createListenDecodePump } from './listen-decode-pump'
import { createListenStopController } from './listen-stop-controller'
import { createListenTranscriptPipeline } from './listen-transcript-pipeline'
import { createListenWorkerHost } from './listen-worker-host'
import type { TranscriptLine } from '@shared/ipc'

const FACTORIES = [
  './listen-transcript-pipeline',
  './listen-worker-host',
  './listen-decode-pump',
  './listen-broker-transport',
  './listen-stop-controller'
] as const

function source(specifier: string): string {
  return readModuleSource(__dirname, specifier).text.replace(/\r\n/g, '\n')
}

function bag(): Record<string, any> {
  const target: Record<string, any> = {}
  return new Proxy(target, {
    get(box, prop) {
      if (typeof prop !== 'string') return box[prop as unknown as string]
      if (!(prop in box)) {
        const refLike =
          prop.endsWith('Ref') ||
          prop === 'queue' ||
          prop === 'busy' ||
          prop === 'channels' ||
          prop === 'parakeetFailures' ||
          prop === 'workerIdleTimer'
        if (refLike) {
          box[prop] =
            prop === 'linesRef'
              ? { current: [] as TranscriptLine[] }
              : prop === 'cloudSegmentLinesRef' || prop === 'cloudSttPushesRef'
                ? { current: new Map() }
                : prop === 'repeatRunRef'
                  ? { current: { key: '', speaker: '', count: 0 } }
                  : prop === 'brokerStopCallbacksRef'
                    ? { current: [] }
                    : prop === 'themRunRef'
                      ? { current: '' }
                      : { current: null }
        }
      }
      return box[prop]
    },
    set(box, prop, value) {
      box[prop as string] = value
      return true
    }
  })
}

describe('listen factories stay imported by listen.ts and do not import each other', () => {
  it('resolves the five factories and keeps every one reachable from listen.ts', () => {
    const listen = source('./listen')
    for (const specifier of FACTORIES) {
      const text = source(specifier)
      expect(text.length).toBeGreaterThan(0)
      const base = specifier.slice(2)
      expect(listen).toContain(`from './${base}'`)
      for (const other of FACTORIES) {
        if (other === specifier) continue
        expect(text).not.toContain(`from '${other}'`)
      }
      expect(text).not.toMatch(/(^|[^.\w])import\s*\(/)
      for (const line of text.split('\n')) expect(line.length).toBeLessThanOrEqual(120)
      expect(text.split('\n').length).toBeLessThan(800)
    }
    expect(listen.split('\n').length).toBeLessThanOrEqual(800)
    expect(listen).not.toContain('sys = await acquireLoopback(myEpoch)')
    expect(listen).toContain('const SR = 16000')
    expect(listen).toContain("quality: 'best' | 'fast' = 'best'")
    expect(listen).toContain("engine: 'whisper' | 'parakeet' | 'apple' | 'cohere' | 'cloud' = 'parakeet'")
  })
})

describe('moved source pins keep their text', () => {
  it('decode pump keeps the epoch loopback acquire, echo guard, and missing-side note', () => {
    const decode = source('./listen-decode-pump')
    expect(decode).toMatch(/sys = await acquireLoopback\(myEpoch\)/)
    expect(decode).toContain('do NOT call t.stop() on the returned video track')
    expect(decode).toContain('missingSideCapture')
    expect(decode).toMatch(/if \(feedEmptyIsEcho\(res\)\) \{\s*\n\s*parakeetEmptyRunRef\.current = 0/)
    expect(decode).toContain('postMessage(tentativeLanguageMessage(detected, found))')
  })

  it('forwards partial windows and drops an echo caption from the decode pump', () => {
    const decode = source('./listen-decode-pump')
    expect(decode).toContain('parakeetFeed(job.audio, job.speaker, job.startedAt, job.partial)')
    expect(decode).toContain('appleSpeechFeed(job.audio, job.speaker, job.startedAt, job.partial)')
    expect(decode).toContain('dropProvisionalSpeaker(job.speaker)')
  })

  it('worker host keeps the prewarm quality choice', () => {
    const worker = source('./listen-worker-host')
    expect(worker).toMatch(/const warmQuality = asrQuality === 'fast' \? 'fast' : 'best'/)
    expect(worker).toContain('pump() // drain windows captured while the model loaded')
  })

  it('pipeline keeps the 150-line cap and the question trigger', () => {
    const pipeline = source('./listen-transcript-pipeline')
    const at = pipeline.indexOf('const next = [...withoutStale, line]')
    expect(at).toBeGreaterThan(-1)
    expect(pipeline.slice(at, pipeline.indexOf('setLines(next', at))).toMatch(/next\.slice\(/)
    expect(pipeline).toContain('classifyTurn(themRunRef.current)')
    expect(pipeline).toMatch(
      new RegExp(
        "if \\(trigger\\) \\{\\s*themRunRef\\.current = ''\\s*" +
          "if \\(trigger\\.kind === 'question'\\) onQRef\\.current\\?\\.\\(line, trigger\\)"
      )
    )
    expect(pipeline).toContain('compiledCorrectionsForRef.current !== corrections')
    expect(pipeline).toContain('compiledCasingForRef.current !== entityNames')
  })

  it('broker flush replaces the callback array and still invokes aborted', () => {
    const broker = source('./listen-broker-transport')
    expect(broker).toContain('brokerStopCallbacksRef.current = []')
    expect(broker).not.toContain('brokerStopCallbacksRef.current.splice(0')
    expect(broker).toContain('releaseMeetingAdmission(startedAt)')
    expect(broker).toContain('void window.toto.setListeningState(false, startedAt).catch(() => {})')
    expect(broker).toContain('void bootSessionEngines(')
    expect(broker).toContain('await openAdmittedCapture(')
    expect(broker).not.toContain('void (async () => {')
  })
})

describe('transcript pipeline behaviour', () => {
  function pipelineHost(live = true) {
    const lines: TranscriptLine[] = []
    const host = bag()
    host.linesRef = { current: lines }
    host.setLines = (next: TranscriptLine[]) => {
      lines.splice(0, lines.length, ...next)
      host.linesRef.current = lines
    }
    host.themRunRef = { current: '' }
    host.repeatRunRef = { current: { key: '', speaker: '', count: 0 } }
    host.provisionalRef = { current: null }
    host.onQRef = { current: undefined }
    host.cloudSttFinalizingRef = { current: false }
    host.cloudSegmentLinesRef = { current: new Map() }
    host.sessionStartedAtRef = { current: undefined }
    host.liveNow = () => live
    return { host, lines, pipeline: createListenTranscriptPipeline(() => host) }
  }

  it('drops empty and non-speech lines and ignores results after the session is dead', () => {
    const dead = pipelineHost(false)
    expect(dead.pipeline.commitLine('hello there', 'you')).toBeNull()
    expect(dead.lines).toEqual([])
    const live = pipelineHost(true)
    expect(live.pipeline.commitLine('   ', 'you')).toBeNull()
    expect(live.pipeline.commitLine('[BELL RINGS]', 'you')).toBeNull()
    expect(live.lines).toEqual([])
  })

  it('caps the live transcript at 150 lines and suppresses the third identical copy', () => {
    const { pipeline, lines } = pipelineHost(true)
    for (let i = 0; i < 151; i++) {
      expect(pipeline.commitLine(`Roadmap item ${i} stays in the notes`, 'you')).not.toBeNull()
    }
    expect(lines).toHaveLength(150)
    expect(lines[0]?.text).toContain('Roadmap item 1')
    expect(lines[149]?.text).toContain('Roadmap item 150')
    const dup = pipelineHost(true)
    expect(dup.pipeline.commitLine('same phrase again today', 'you')).not.toBeNull()
    expect(dup.pipeline.commitLine('same phrase again today', 'you')).not.toBeNull()
    expect(dup.pipeline.commitLine('same phrase again today', 'you')).toBeNull()
    expect(dup.lines).toHaveLength(2)
  })

  it('fires onQuestion once for a classified them question and then clears the run', () => {
    const { host, pipeline } = pipelineHost(true)
    const onQuestion = vi.fn()
    host.onQRef.current = onQuestion
    expect(pipeline.commitLine('Why is it too expensive for Acme', 'them')).not.toBeNull()
    expect(onQuestion).toHaveBeenCalledTimes(1)
    expect(host.themRunRef.current).toBe('')
    onQuestion.mockClear()
    expect(pipeline.commitLine('The budget moved last week', 'you')).not.toBeNull()
    expect(onQuestion).not.toHaveBeenCalled()
  })

  it('applies a correction once per list identity and leaves an empty correction list alone', () => {
    const { pipeline, lines } = pipelineHost(true)
    const corrections = [{ from: 'Toto', to: 'Métis' }]
    pipeline.syncVocabulary(corrections, [])
    pipeline.syncVocabulary(corrections, [])
    expect(pipeline.commitLine('Toto heard the point', 'you')).not.toBeNull()
    expect(lines[0]?.text).toContain('Métis')
    pipeline.syncVocabulary([], undefined)
    expect(pipeline.commitLine('Toto heard it again', 'you')).not.toBeNull()
    expect(lines[1]?.text).toContain('Toto')
  })

  it('drops whole-line captions and blank text, and keeps real speech around punctuation', () => {
    const { pipeline, lines } = pipelineHost(true)
    expect(pipeline.commitLine('(applause)', 'them')).toBeNull()
    expect(pipeline.commitLine('thanks.', 'you')).toBeNull()
    expect(pipeline.commitLine('Ok?', 'them')).not.toBeNull()
    expect(pipeline.commitLine('he said (loudly) hi', 'you')).not.toBeNull()
    expect(lines.map((line) => line.text)).toEqual(['Ok?', 'he said (loudly) hi'])
  })

  it('escapes correction metacharacters and ignores a blank source word', () => {
    const { pipeline, lines } = pipelineHost(true)
    pipeline.syncVocabulary(
      [
        { from: 'a.b', to: 'AB' },
        { from: '   ', to: 'gone' }
      ],
      undefined
    )
    expect(pipeline.commitLine('a.b heard axb', 'you')).not.toBeNull()
    expect(lines[0]?.text).toContain('AB heard axb')
    expect(lines[0]?.text).not.toContain('gone')
  })

  it('recompiles when a new corrections array has the same pairs', () => {
    const { pipeline, lines } = pipelineHost(true)
    pipeline.syncVocabulary([{ from: 'Toto', to: 'Métis' }], [])
    pipeline.syncVocabulary([{ from: 'Toto', to: 'AskToto' }], [])
    expect(pipeline.commitLine('Toto heard the point', 'you')).not.toBeNull()
    expect(lines[0]?.text).toContain('AskToto')
    expect(lines[0]?.text).not.toContain('Métis')
  })
})

const PORTUGUESE_PROBE = 'a gente vai ver isso com você, não é, para o contrato agora'

describe('decode pump scores the opening tentative pin', () => {
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window
  })

  async function postedTentative(feed: unknown): Promise<unknown[]> {
    const postMessage = vi.fn()
    const host = bag()
    host.sessionEpochRef = { current: 4 }
    host.engineRef = { current: 'whisper' }
    host.asrLanguageRef = { current: 'auto' }
    host.probePinnedRef = { current: false }
    host.probeWindowCountRef = { current: 1 }
    host.pinnedLangRef = { current: null }
    host.probeSwitchRunRef = { current: null }
    host.workerRef = { current: { postMessage } }
    host.liveNow = () => true
    host.setState = vi.fn()
    const decode = createListenDecodePump(() => host)
    ;(globalThis as { window?: unknown }).window = { toto: { parakeetFeed: () => Promise.resolve(feed) } }
    decode.probeLanguageWindow(new Float32Array([0.2]), 'you', 123)
    await vi.waitFor(() => expect(postMessage).toHaveBeenCalled())
    return postMessage.mock.calls.map((call) => call[0]).filter((message) => message?.tentative === true)
  }

  it('posts the helper message for an object transcript', async () => {
    const found = detectLanguages(PORTUGUESE_PROBE)
    expect(found.primary).toBeTruthy()
    await expect(postedTentative({ text: PORTUGUESE_PROBE })).resolves.toEqual([
      tentativeLanguageMessage(found.primary as string, found)
    ])
  })

  it('posts the helper message when Parakeet returns a bare string', async () => {
    const found = detectLanguages(PORTUGUESE_PROBE)
    expect(found.primary).toBeTruthy()
    await expect(postedTentative(PORTUGUESE_PROBE)).resolves.toEqual([
      tentativeLanguageMessage(found.primary as string, found)
    ])
  })
})

function livePumpHost(engine: 'parakeet' | 'apple'): Record<string, any> {
  const host = bag()
  host.engineRef = { current: engine }
  host.readyNow = () => true
  host.sessionEpochRef = { current: 4 }
  host.queue = { current: [] as Array<Record<string, unknown>> }
  host.busy = { current: false }
  host.parakeetFailures = { current: 0 }
  host.parakeetEmptyRunRef = { current: 0 }
  host.setState = vi.fn()
  host.beginProvisional = vi.fn()
  host.clearProvisional = vi.fn()
  host.commitLine = vi.fn()
  host.dropProvisionalSpeaker = vi.fn()
  return host
}

describe('decode pump partial windows and echo captions', () => {
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window
  })

  it('forwards a Parakeet partial and drops an object echo without dropping a bare string', async () => {
    const host = livePumpHost('parakeet')
    const audio = Float32Array.from([0.2, 0.2, 0.2])
    const parakeetFeed = vi.fn(async () => 'plain words')
    ;(globalThis as { window?: unknown }).window = { toto: { parakeetFeed } }
    const decode = createListenDecodePump(() => host)
    host.queue.current.push({ audio, speaker: 'them', partial: true, startedAt: 44 })
    decode.pump()
    await vi.waitFor(() => expect(host.busy.current).toBe(false))
    expect(parakeetFeed).toHaveBeenCalledWith(audio, 'them', 44, true)
    expect(host.commitLine).toHaveBeenCalledWith('plain words', 'them', undefined, true)
    expect(host.dropProvisionalSpeaker).not.toHaveBeenCalled()

    parakeetFeed.mockResolvedValueOnce({ text: 'kept words', echo: true, name: 'Alice' })
    host.commitLine.mockClear()
    host.queue.current.push({ audio, speaker: 'you', partial: false, startedAt: 45 })
    decode.pump()
    await vi.waitFor(() => expect(host.dropProvisionalSpeaker).toHaveBeenCalledWith('you'))
    expect(parakeetFeed).toHaveBeenLastCalledWith(audio, 'you', 45, false)
    expect(host.commitLine).toHaveBeenCalledWith('kept words', 'you', 'Alice', false)
  })

  it('drops Apple echo silence and still counts a later non-echo empty window', async () => {
    const host = livePumpHost('apple')
    const audio = Float32Array.from([0.2, 0.2, 0.2])
    const appleSpeechFeed = vi.fn(async () => ({ text: '', echo: true }))
    ;(globalThis as { window?: unknown }).window = { toto: { appleSpeechFeed } }
    const decode = createListenDecodePump(() => host)
    host.queue.current.push({ audio, speaker: 'them', partial: false, startedAt: 44 })
    decode.pump()
    await vi.waitFor(() => expect(host.busy.current).toBe(false))
    expect(appleSpeechFeed).toHaveBeenCalledWith(audio, 'them', 44, false)
    expect(host.dropProvisionalSpeaker).toHaveBeenCalledWith('them')
    expect(host.parakeetEmptyRunRef.current).toBe(0)
    expect(host.commitLine).not.toHaveBeenCalled()

    host.dropProvisionalSpeaker.mockClear()
    appleSpeechFeed.mockResolvedValueOnce({ text: '', echo: false })
    host.queue.current.push({ audio, speaker: 'them', partial: false, startedAt: 46 })
    decode.pump()
    await vi.waitFor(() => expect(host.parakeetEmptyRunRef.current).toBe(1))
    expect(host.dropProvisionalSpeaker).not.toHaveBeenCalled()
  })

  it('applies the same label promise and does not embed a warming line again', async () => {
    const host = livePumpHost('parakeet')
    host.commitLine = vi.fn(() => 90)
    host.attachSpeakerName = vi.fn()
    host.dropCommittedLine = vi.fn()
    const audio = Float32Array.from([0.2, 0.2, 0.2])
    let resolveLabel: (value: { name: string; displayName?: string }) => void = () => undefined
    const pending = new Promise<{ name: string; displayName?: string }>((resolve) => {
      resolveLabel = resolve
    })
    const parakeetFeed = vi.fn(async () => ({
      text: 'hello',
      name: 'Speaker separation is warming up',
      separation: 'warming' as const,
      pending
    }))
    const speakerEmbed = vi.fn(async () => ({ name: 'Speaker 9' }))
    ;(globalThis as { window?: unknown }).window = { toto: { parakeetFeed, speakerEmbed } }
    const decode = createListenDecodePump(() => host)
    host.queue.current.push({ audio, speaker: 'them', partial: false, startedAt: 44 })
    decode.pump()
    await vi.waitFor(() =>
      expect(host.commitLine).toHaveBeenCalledWith('hello', 'them', 'Speaker separation is warming up', false)
    )
    expect(speakerEmbed).not.toHaveBeenCalled()
    resolveLabel({ name: 'Speaker 2', displayName: 'Nia Moss' })
    await vi.waitFor(() => expect(host.attachSpeakerName).toHaveBeenCalledWith(90, 'Nia Moss'))
    expect(speakerEmbed).not.toHaveBeenCalled()

    host.attachSpeakerName.mockClear()
    speakerEmbed.mockClear()
    parakeetFeed.mockResolvedValueOnce({
      text: 'echoed',
      echo: true,
      name: 'Speaker separation is warming up'
    })
    host.queue.current.push({ audio, speaker: 'them', partial: false, startedAt: 45 })
    decode.pump()
    await vi.waitFor(() => expect(host.busy.current).toBe(false))
    expect(speakerEmbed).not.toHaveBeenCalled()
    expect(host.attachSpeakerName).not.toHaveBeenCalled()
  })

  it('does not drop a provisional caption when the Parakeet feed rejects', async () => {
    const host = livePumpHost('parakeet')
    const audio = Float32Array.from([0.2, 0.2, 0.2])
    const parakeetFeed = vi.fn(async () => Promise.reject(new Error('feed down')))
    ;(globalThis as { window?: unknown }).window = { toto: { parakeetFeed } }
    const decode = createListenDecodePump(() => host)
    host.queue.current.push({ audio, speaker: 'them', partial: false, startedAt: 44 })
    decode.pump()
    await vi.waitFor(() => expect(host.busy.current).toBe(false))
    expect(parakeetFeed).toHaveBeenCalledWith(audio, 'them', 44, false)
    expect(host.dropProvisionalSpeaker).not.toHaveBeenCalled()
    expect(host.commitLine).not.toHaveBeenCalled()
    expect(host.parakeetFailures.current).toBeGreaterThan(0)
  })

  it('passes French on a live window and keeps an English pin or a junk detection unhinted', async () => {
    const host = livePumpHost('parakeet')
    host.asrLanguageRef = { current: 'fr-CA' }
    host.pinnedLangRef = { current: null }
    const audio = Float32Array.from([0.2, 0.2, 0.2])
    const parakeetFeed = vi.fn(async () => 'bonjour')
    ;(globalThis as { window?: unknown }).window = { toto: { parakeetFeed } }
    const decode = createListenDecodePump(() => host)
    host.queue.current.push({ audio, speaker: 'them', partial: false, startedAt: 44 })
    decode.pump()
    await vi.waitFor(() => expect(host.busy.current).toBe(false))
    expect(parakeetFeed).toHaveBeenCalledWith(audio, 'them', 44, false, 'fr')

    parakeetFeed.mockClear()
    host.asrLanguageRef.current = 'en'
    host.pinnedLangRef.current = 'fr\nno'
    host.queue.current.push({ audio, speaker: 'you', partial: true, startedAt: 45 })
    decode.pump()
    await vi.waitFor(() => expect(parakeetFeed).toHaveBeenCalled())
    expect(parakeetFeed).toHaveBeenCalledWith(audio, 'you', 45, true)
  })
})

describe('stop controller pause and broker flush', () => {
  afterEach(() => {
    vi.useRealTimers()
    delete (globalThis as { window?: unknown }).window
  })

  function sessionHost(session = initialListenSession()) {
    const host = bag()
    const box = { session }
    host.sessionRef = {
      get current() {
        return box.session
      },
      set current(next) {
        box.session = next
      }
    }
    host.sessionEpochRef = { current: session.epoch }
    host.liveNow = () => isListenSessionLive(box.session)
    host.pausedNow = () => box.session.phase === 'paused'
    host.stoppingNow = () => box.session.phase === 'stopping'
    host.crashedNow = () => box.session.crashed
    host.commitSession = (action: Parameters<typeof listenPhaseReducer>[1]) => {
      box.session = listenPhaseReducer(box.session, action)
      return box.session
    }
    host.notifyMeetingPhase = vi.fn()
    host.clearNoSpeechWarning = vi.fn()
    host.channels = { current: {} }
    host.queue = { current: [] }
    host.busy = { current: false }
    host.themWatchdogRef = { current: null }
    host.activeBrokerSpeechRef = { current: null }
    return { host, box }
  }

  it('does not pause before admission, while stopping, or when already paused', () => {
    const idle = sessionHost()
    const stop = createListenStopController(() => idle.host)
    stop.pause()
    expect(idle.box.session.phase).toBe('idle')
    expect(idle.host.notifyMeetingPhase).not.toHaveBeenCalled()

    const stopping = sessionHost({ ...initialListenSession(), phase: 'stopping', admitted: true, epoch: 2 })
    stopping.host.sessionEpochRef.current = 2
    const stoppingCtl = createListenStopController(() => stopping.host)
    stoppingCtl.pause()
    expect(stopping.box.session.phase).toBe('stopping')

    const paused = sessionHost({ ...initialListenSession(), phase: 'paused', admitted: true, epoch: 3 })
    paused.host.sessionEpochRef.current = 3
    const pausedCtl = createListenStopController(() => paused.host)
    pausedCtl.pause()
    expect(paused.box.session.phase).toBe('paused')
    expect(paused.host.notifyMeetingPhase).not.toHaveBeenCalled()

    const unadmitted = sessionHost({ ...initialListenSession(), phase: 'capturing', admitted: false, epoch: 5 })
    unadmitted.host.sessionEpochRef.current = 5
    const unadmittedCtl = createListenStopController(() => unadmitted.host)
    unadmittedCtl.pause()
    expect(unadmitted.box.session.phase).toBe('capturing')
    expect(unadmitted.host.notifyMeetingPhase).not.toHaveBeenCalled()
  })

  it('pauses an admitted capturing session only after main accepts', async () => {
    const admitted = sessionHost({ ...initialListenSession(), phase: 'capturing', admitted: true, epoch: 4 })
    admitted.host.sessionEpochRef.current = 4
    admitted.host.notifyMeetingPhase = vi.fn(async () => true)
    admitted.host.captureAdmissionIsOpen = () => true
    const stop = createListenStopController(() => admitted.host)
    stop.pause()
    expect(admitted.box.session.phase).toBe('capturing')
    expect(admitted.host.notifyMeetingPhase).toHaveBeenCalledWith('pause')
    await vi.waitFor(() => expect(admitted.box.session.phase).toBe('paused'))
    expect(admitted.host.clearNoSpeechWarning).toHaveBeenCalledTimes(1)
  })

  it('keeps capturing when main refuses pause or the phase call throws', async () => {
    const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))
    const refused = sessionHost({ ...initialListenSession(), phase: 'capturing', admitted: true, epoch: 8 })
    refused.host.sessionEpochRef.current = 8
    refused.host.notifyMeetingPhase = vi.fn(async () => false)
    refused.host.captureAdmissionIsOpen = () => true
    createListenStopController(() => refused.host).pause()
    await settle()
    expect(refused.box.session.phase).toBe('capturing')
    expect(refused.host.notifyMeetingPhase).toHaveBeenCalledWith('pause')
    expect(refused.host.clearNoSpeechWarning).not.toHaveBeenCalled()

    const thrown = sessionHost({ ...initialListenSession(), phase: 'capturing', admitted: true, epoch: 9 })
    thrown.host.sessionEpochRef.current = 9
    thrown.host.notifyMeetingPhase = vi.fn(async () => {
      throw new Error('phase ipc failed')
    })
    thrown.host.captureAdmissionIsOpen = () => true
    createListenStopController(() => thrown.host).pause()
    await settle()
    expect(thrown.box.session.phase).toBe('capturing')
    expect(thrown.host.clearNoSpeechWarning).not.toHaveBeenCalled()
  })

  it('flushes superseded broker stops with aborted and survives a throwing observer', () => {
    const host = bag()
    const first = vi.fn()
    const boom = vi.fn(() => {
      throw new Error('observer failed')
    })
    const second = vi.fn()
    const owned = [first, boom, second]
    host.brokerStopCallbacksRef = { current: owned }
    ;(globalThis as { window?: unknown }).window = {
      toto: { setListeningState: vi.fn(() => Promise.resolve(false)) }
    }
    const broker = createListenBrokerTransport(() => host)
    broker.flushBrokerStopCallbacks('aborted')
    expect(host.brokerStopCallbacksRef.current).toEqual([])
    expect(host.brokerStopCallbacksRef.current).not.toBe(owned)
    expect(first).toHaveBeenCalledWith('aborted')
    expect(boom).toHaveBeenCalledWith('aborted')
    expect(second).toHaveBeenCalledWith('aborted')
    broker.releaseMeetingAdmission(1700000000000)
    const toto = (globalThis as { window: { toto: { setListeningState: ReturnType<typeof vi.fn> } } }).window.toto
    expect(toto.setListeningState).toHaveBeenCalledWith(false, 1700000000000)
  })

  it('flushes an empty stop list and swallows a rejected admission release', async () => {
    const host = bag()
    host.brokerStopCallbacksRef = { current: [] }
    const setListeningState = vi.fn(() => Promise.reject(new Error('ipc down')))
    ;(globalThis as { window?: unknown }).window = { toto: { setListeningState } }
    const broker = createListenBrokerTransport(() => host)
    broker.flushBrokerStopCallbacks('aborted')
    expect(host.brokerStopCallbacksRef.current).toEqual([])
    broker.releaseMeetingAdmission(42)
    await Promise.resolve()
    expect(setListeningState).toHaveBeenCalledWith(false, 42)
  })
})
