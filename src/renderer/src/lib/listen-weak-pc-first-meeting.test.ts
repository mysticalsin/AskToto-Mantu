import { afterEach, describe, expect, it, vi } from 'vitest'
import { dispatchCohereSherpaWindow } from './listen-cohere-sherpa'
import { createListenDecodePump } from './listen-decode-pump'
import { parakeetWarming } from './listen-parakeet-window'
import * as sherpa from './listen-whisper-sherpa'

afterEach(() => {
  vi.unstubAllGlobals()
})

/** A host where every ref the pump reads exists and every callback is a no-op. */
function pumpHost(asrLanguage: string, pinnedLang: string | null): Record<string, any> {
  const host: Record<string, any> = {
    engineRef: { current: 'whisper' },
    asrLanguageRef: { current: asrLanguage },
    pinnedLangRef: { current: pinnedLang },
    queue: { current: [{ audio: new Float32Array(1600).fill(0.2), speaker: 'you', partial: false }] },
    busy: { current: false },
    sessionEpochRef: { current: 1 },
    parakeetFailures: { current: 0 },
    themDegradedRef: { current: null },
    readyNow: () => true
  }
  return new Proxy(host, {
    get(target, prop: string) {
      if (!(prop in target)) target[prop] = prop.endsWith('Ref') ? { current: null } : () => {}
      return target[prop]
    }
  })
}

async function decodedLanguage(asrLanguage: string, pinnedLang: string | null): Promise<unknown> {
  const whisperSherpaFeed = vi.fn(async (..._args: unknown[]) => '')
  vi.stubGlobal('window', { toto: { whisperSherpaFeed } })
  const host = pumpHost(asrLanguage, pinnedLang)
  createListenDecodePump(() => host).pump()
  await vi.waitFor(() => expect(whisperSherpaFeed).toHaveBeenCalled())
  return whisperSherpaFeed.mock.calls[0]?.[4]
}

const { dispatchWhisperSherpaWindow } = sherpa

describe('Whisper is never locked to a language read from its own text', () => {
  it('stays on auto after a pin', async () => {
    expect(await decodedLanguage('auto', 'English')).toBe('auto')
  })

  it('keeps a language the person chose', async () => {
    expect(await decodedLanguage('French', 'English')).toBe('French')
  })
})

describe('the model already on disk covers a meeting that starts before the download', () => {
  // Read through a cast: the type check runs before the tests and these exports are newer than it may see.
  const bundled = sherpa as unknown as {
    claimBundledWhisper?: (language: string) => Promise<boolean>
    releaseBundledWhisper?: () => void
  }

  afterEach(() => bundled.releaseBundledWhisper?.())

  function bridge(tierReady: boolean, onDisk = true) {
    const whisperTierInstall = vi.fn(async () => ({ ok: true }))
    vi.stubGlobal('window', {
      toto: {
        whisperSherpaFeed: vi.fn(),
        whisperTierState: vi.fn(async () => ({ ready: tierReady })),
        whisperTierInstall,
        asrBundled: vi.fn(async () => onDisk)
      }
    })
    return { whisperTierInstall }
  }

  it('takes the meeting for a chosen language and downloads the better model behind it', async () => {
    const { whisperTierInstall } = bridge(false)
    expect(await bundled.claimBundledWhisper?.('Japanese')).toBe(true)
    expect(whisperTierInstall).toHaveBeenCalledTimes(1)
    expect(whisperTierInstall).toHaveBeenCalledWith({ automatic: true })
    // Both gates stay closed for the whole session, so it never changes model half way.
    expect(sherpa.hasWhisperSherpaBoot()).toBe(false)
    expect(sherpa.hasWhisperSherpaFeed()).toBe(false)
    bundled.releaseBundledWhisper?.()
    expect(sherpa.hasWhisperSherpaBoot()).toBe(true)
  })

  it.each([
    ['the language is auto: the on-disk model would write English', 'auto', false, true],
    ['the better model is ready', 'French', true, true],
    ['nothing is on disk', 'French', false, false]
  ])('stands aside when %s', async (_why, language, tierReady, onDisk) => {
    bridge(tierReady as boolean, onDisk as boolean)
    expect(await bundled.claimBundledWhisper?.(language as string)).toBe(false)
    expect(sherpa.hasWhisperSherpaBoot()).toBe(true)
  })
})

// A speech helper that cannot be started again fails every window. The bar kept saying it was waiting for speech.
describe('a Whisper decoder that fails every window says so', () => {
  it('shows a line after three lost windows and takes it back when one decodes', async () => {
    let broken = true
    const whisperSherpaFeed = vi.fn(async () => {
      if (broken) throw new Error('helper gone')
      return 'hello again'
    })
    vi.stubGlobal('window', { toto: { whisperSherpaFeed } })
    const host = pumpHost('French', null)
    let shown: { error: string | null } = { error: null }
    host.setState = (next: (s: typeof shown) => typeof shown) => {
      shown = next(shown)
    }
    host.queue.current = []
    const pump = createListenDecodePump(() => host)
    const window = () => ({ audio: new Float32Array(1600).fill(0.2), speaker: 'you', partial: false })
    const decodeOne = async (calls: number) => {
      host.queue.current.push(window())
      pump.pump()
      await vi.waitFor(() => expect(whisperSherpaFeed).toHaveBeenCalledTimes(calls))
      await vi.waitFor(() => expect(host.busy.current).toBe(false))
    }

    for (const calls of [1, 2, 3]) await decodeOne(calls)
    expect(shown.error).toMatch(/could not be transcribed/i)
    broken = false
    await decodeOne(4)
    expect(shown.error).toBeNull()
  })
})

// The helper loads the model on the first window it is sent. 68 s was measured once on a weak PC.
describe('a window sent while the model is still loading is kept', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  async function decodeAfterLoad(engine: 'whisper' | 'cohere') {
    vi.useFakeTimers()
    const slow = () => new Promise<string>((resolve) => setTimeout(() => resolve('the first sentence'), 68_000))
    vi.stubGlobal('window', { toto: { whisperSherpaFeed: slow, cohereSherpaFeed: slow } })
    const commitLine = vi.fn((_text: string) => 1)
    const opts = {
      audio: new Float32Array(1600).fill(0.2),
      speaker: 'you' as const,
      language: 'auto',
      jobEpoch: 1,
      currentEpoch: () => 1,
      clearProvisional: () => {},
      dropProvisionalSpeaker: () => {},
      commitLine,
      setBusy: () => {},
      pump: () => {}
    }
    if (engine === 'whisper') dispatchWhisperSherpaWindow(opts)
    else dispatchCohereSherpaWindow(opts)
    await vi.advanceTimersByTimeAsync(30_000)
    const waitingAt30s = parakeetWarming()
    await vi.advanceTimersByTimeAsync(40_000)
    return { commitLine, waitingAt30s, opts }
  }

  it('with Whisper', async () => {
    const { commitLine } = await decodeAfterLoad('whisper')
    expect(commitLine.mock.calls.map((call) => call[0])).toEqual(['the first sentence'])
  })

  it('with Cohere, and Stop can tell the engine is still working', async () => {
    const { commitLine, waitingAt30s } = await decodeAfterLoad('cohere')
    expect(commitLine.mock.calls.map((call) => call[0])).toEqual(['the first sentence'])
    expect(waitingAt30s).toBe(true)
    expect(parakeetWarming()).toBe(false)
  })

  it('stops counting a Cohere decode as progress once the model has answered', async () => {
    const { opts } = await decodeAfterLoad('cohere')
    dispatchCohereSherpaWindow(opts)
    // A later slow window is a stuck engine, so Stop's own idle limit applies again.
    expect(parakeetWarming()).toBe(false)
    await vi.advanceTimersByTimeAsync(70_000)
  })
})

describe('Stop can tell a stuck Whisper from a slow one', () => {
  it('counts windows that fail in a row and forgets them after one that works', async () => {
    let works = false
    const whisperSherpaFeed = vi.fn(async () => {
      if (!works) throw new Error('no model')
      return 'back again'
    })
    vi.stubGlobal('window', { toto: { whisperSherpaFeed } })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const host = pumpHost('French', null)
    const window = () => ({ audio: new Float32Array(1600).fill(0.2), speaker: 'you', partial: false })
    host.queue.current = [window(), window(), window()]
    createListenDecodePump(() => host).pump()
    await vi.waitFor(() => expect(host.parakeetFailures.current).toBe(3))

    works = true
    host.queue.current = [window()]
    createListenDecodePump(() => host).pump()
    await vi.waitFor(() => expect(host.parakeetFailures.current).toBe(0))
  })
})
