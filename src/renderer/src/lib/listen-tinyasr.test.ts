import { afterEach, describe, expect, it, vi } from 'vitest'
import { liveEngineForLanguage } from '@shared/parakeet-languages'
import type { SpeechModelCard } from '@shared/speech-model-cards'
import { createListenDecodePump } from './listen-decode-pump'
import { gateStartEngine } from './listen-engine-fallback'
import { recognizerStatusFor, statusAfterLanguageChange } from './listen-recognizer-status'
import { resolveListenEngine } from './listen-startup-policy'
import { stopDrainNoProgressMs } from './listen-stop-drain'
import { bootTinyAsrSession, fallbackReason } from './listen-tinyasr'
import { loadModelForStop } from './listen-stop-model-load'
import { createListenWorkerHost } from './listen-worker-host'

afterEach(() => {
  vi.unstubAllGlobals()
})

const card = (state: SpeechModelCard['state'], over: Partial<SpeechModelCard> = {}): SpeechModelCard => ({
  id: 'tinyasr-v1',
  label: 'TinyASR',
  downloadBytes: 70_291_291,
  languages: ['en', 'fr'],
  state,
  progress: 0,
  picked: false,
  ...over
})

/** `states` is what main answers, one per ask; the last one repeats. */
function start(states: SpeechModelCard[], language = 'auto', feed: () => Promise<string> = async () => '') {
  const speechModels = vi.fn(async (_request?: unknown) => ({
    cards: [states.length > 1 ? states.shift()! : states[0]!],
    pace: { meeting: 0, behind: false }
  }))
  const tinyAsrFeed = vi.fn((..._args: unknown[]) => feed())
  vi.stubGlobal('window', { toto: { speechModels, tinyAsrFeed } })
  const calls = { setReadyNow: vi.fn(), onLoading: vi.fn(), onReady: vi.fn(), onFail: vi.fn(), pump: vi.fn() }
  const done = bootTinyAsrSession({ language, isOpen: () => true, ...calls })
  return { done, speechModels, tinyAsrFeed, ...calls }
}

describe('a meeting starts TinyASR', () => {
  it('downloads a missing model, follows it, then loads it with an empty window', async () => {
    const s = start([card('not-downloaded'), card('downloading', { progress: 0.5 }), card('ready')])
    await s.done
    expect(s.speechModels).toHaveBeenNthCalledWith(2, { action: 'download', id: 'tinyasr-v1' })
    expect(s.onLoading).toHaveBeenCalledWith(50)
    const [audio, speaker, startedAt, partial, language] = s.tinyAsrFeed.mock.calls[0]!
    expect([(audio as Float32Array).length, speaker, startedAt, partial, language]).toEqual([
      0,
      'you',
      undefined,
      true,
      'auto'
    ])
    expect(s.onReady).toHaveBeenCalledWith(expect.objectContaining({ engine: 'tinyasr', model: 'tinyasr-v1' }))
    expect(s.onFail).not.toHaveBeenCalled()
  })

  it('reports a model that cannot load, so that the meeting goes to Whisper', async () => {
    const s = start([card('ready')], 'auto', async () => {
      throw new Error('native part missing')
    })
    await s.done
    expect(s.onFail).toHaveBeenCalledWith('native part missing')
    expect(s.onReady).not.toHaveBeenCalled()
  })

  it('downloads nothing for a model that cannot run here', async () => {
    const s = start([card('not-downloaded', { problem: 'component' })])
    await s.done
    expect(s.speechModels).toHaveBeenCalledTimes(1)
    expect(s.onFail).toHaveBeenCalledTimes(1)
  })

  it('reports a failed download with its reason', async () => {
    const s = start([card('failed', { error: 'HTTP 404' })])
    await s.done
    expect(s.onFail).toHaveBeenCalledWith('HTTP 404')
    expect(s.tinyAsrFeed).not.toHaveBeenCalled()
  })

  it('asks for nothing in a language it does not know', async () => {
    const s = start([card('not-downloaded')], 'Welsh')
    await s.done
    expect(s.onFail).toHaveBeenCalledTimes(1)
    expect(s.speechModels).not.toHaveBeenCalled()
  })
})

describe('which engine a TinyASR meeting runs', () => {
  it('is TinyASR, and Whisper for a language it does not know', async () => {
    expect(resolveListenEngine({ asrEngine: 'tinyasr' })).toBe('tinyasr')
    expect(liveEngineForLanguage('tinyasr', 'auto')).toBe('tinyasr')
    expect(liveEngineForLanguage('tinyasr', 'French')).toBe('tinyasr')
    expect(liveEngineForLanguage('tinyasr', 'Welsh')).toBe('whisper')
    expect(liveEngineForLanguage('parakeet', 'Japanese')).toBe('whisper')
  })

  it('starts on a ready Parakeet rather than wait for a download', async () => {
    const gate = await gateStartEngine('tinyasr', undefined, undefined, {
      whisperRuntimeAvailable: () => true,
      parakeetReady: async () => true,
      modelReady: async () => false,
      parakeetCovers: async () => true
    })
    expect(gate.engine).toBe('parakeet')
  })

  it('says why it left TinyASR', () => {
    expect(fallbackReason('tinyasr', 'auto')).toBe('TinyASR failed repeatedly')
    expect(fallbackReason('tinyasr', 'Welsh')).toBe('TinyASR does not know this language')
    expect(fallbackReason('cohere', 'auto')).toBe('Cohere Transcribe 2 failed repeatedly')
  })

  it('shows detection by the engine on automatic, and the chosen language otherwise', () => {
    expect(recognizerStatusFor('tinyasr', null, 'auto', 'English').languageMode).toBe('engine-auto')
    const fixed = recognizerStatusFor('tinyasr', null, 'French', null)
    expect([fixed.languageMode, fixed.language]).toEqual(['explicit', 'French'])
    expect(statusAfterLanguageChange(fixed, 'tinyasr', 'auto', false)?.languageMode).toBe('engine-auto')
  })

  it('has the Stop limit of a model called once per window', () => {
    expect(stopDrainNoProgressMs('tinyasr')).toBe(16_000)
  })
})

/** A host where every ref the pump reads exists and every callback is a no-op. */
function pumpHost(asrLanguage: string): Record<string, any> {
  const host: Record<string, any> = {
    engineRef: { current: 'tinyasr' },
    asrLanguageRef: { current: asrLanguage },
    pinnedLangRef: { current: 'English' },
    queue: { current: [{ audio: new Float32Array(1600).fill(0.2), speaker: 'them', partial: false }] },
    busy: { current: false },
    sessionEpochRef: { current: 1 },
    parakeetFailures: { current: 0 },
    themDegradedRef: { current: null },
    readyNow: () => true,
    updateCaptureEngine: vi.fn(() => false)
  }
  return new Proxy(host, {
    get(target, prop: string) {
      if (!(prop in target)) target[prop] = prop.endsWith('Ref') ? { current: null } : () => {}
      return target[prop]
    }
  })
}

describe('a live window for TinyASR', () => {
  it('is sent with the meeting language, never the pin', async () => {
    const tinyAsrFeed = vi.fn(async (..._args: unknown[]) => '')
    vi.stubGlobal('window', { toto: { tinyAsrFeed } })
    createListenDecodePump(() => pumpHost('auto')).pump()
    await vi.waitFor(() => expect(tinyAsrFeed).toHaveBeenCalled())
    expect(tinyAsrFeed.mock.calls[0]?.[4]).toBe('auto')
  })

  it('goes to Whisper, not to TinyASR, after a change to a language it does not know', () => {
    const tinyAsrFeed = vi.fn(async () => '')
    vi.stubGlobal('window', { toto: { tinyAsrFeed } })
    const host = pumpHost('Welsh')
    createListenDecodePump(() => host).pump()
    expect(host.updateCaptureEngine).toHaveBeenCalledWith(1, 'whisper')
    expect(tinyAsrFeed).not.toHaveBeenCalled()
    expect(host.queue.current).toHaveLength(1)
  })
})

/** The meeting's worker host, with a capture that is open. */
function workerHost(cards: SpeechModelCard[], feed: () => Promise<string> = async () => '') {
  const speechModels = vi.fn(async () => ({ cards: [cards[0]!], pace: { meeting: 0, behind: false } }))
  const tinyAsrFeed = vi.fn((..._args: unknown[]) => feed())
  vi.stubGlobal('window', { toto: { speechModels, tinyAsrFeed } })
  const host = pumpHost('French')
  Object.assign(host, {
    workerRef: { current: null },
    liveNow: () => true,
    captureSessionIsOpen: () => true,
    captureAdmissionIsOpen: () => true,
    updateCaptureEngine: vi.fn(() => true),
    setReadyNow: vi.fn(),
    setState: vi.fn(),
    pump: vi.fn(),
    fallBackToWhisper: vi.fn()
  })
  return { host, tinyAsrFeed, worker: createListenWorkerHost(() => host) }
}

describe('a TinyASR meeting on the path the app takes', () => {
  it('loads TinyASR when the meeting starts', async () => {
    const s = workerHost([card('ready')])
    await s.worker.bootSessionEngines('best', 'tinyasr', 'French', undefined, null, 1, '')
    expect(s.tinyAsrFeed).toHaveBeenCalledTimes(1)
    expect(s.host.setReadyNow).toHaveBeenLastCalledWith(true)
  })

  it('goes on to Whisper when it cannot be loaded', async () => {
    const s = workerHost([card('ready')], async () => {
      throw new Error('blocked')
    })
    await s.worker.bootSessionEngines('best', 'tinyasr', 'French', undefined, null, 1, '')
    expect(s.host.updateCaptureEngine).toHaveBeenCalledWith(1, 'whisper')
  })

  it('holds the windows and loads the files of a language chosen during the meeting', async () => {
    const s = workerHost([card('ready')])
    await s.worker.setLanguage('auto')
    expect(s.host.setReadyNow.mock.calls).toEqual([[false], [true]])
    expect(s.tinyAsrFeed.mock.calls[0]?.[4]).toBe('auto')
    expect(s.host.fallBackToWhisper).not.toHaveBeenCalled()
  })

  it('takes Whisper when the files of the new language cannot be had', async () => {
    const s = workerHost([card('failed', { error: 'HTTP 404' })])
    await s.worker.setLanguage('Japanese')
    expect(s.host.fallBackToWhisper).toHaveBeenCalledTimes(1)
  })

  it('loads TinyASR again for a Stop that ended the first load', async () => {
    const s = workerHost([card('ready')])
    const loaded = await loadModelForStop('tinyasr', {
      language: 'French',
      isOpen: () => true,
      setReadyNow: s.host.setReadyNow,
      pump: s.host.pump
    })
    expect(loaded).toBe(true)
    expect(s.tinyAsrFeed).toHaveBeenCalledTimes(1)
  })
})
