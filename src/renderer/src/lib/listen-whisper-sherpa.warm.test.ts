import { afterEach, describe, expect, it, vi } from 'vitest'
import { bootWhisperSherpaSession } from './listen-whisper-sherpa'

afterEach(() => {
  vi.unstubAllGlobals()
})

/** A downloaded model that is not in memory yet: `loaded` settles when the helper has it. */
function start(isOpen: () => boolean = () => true) {
  let loaded!: () => void
  let failed!: (error: Error) => void
  const whisperSherpaFeed = vi.fn(
    (..._args: unknown[]) =>
      new Promise<string>((resolve, reject) => {
        loaded = () => resolve('')
        failed = reject
      })
  )
  vi.stubGlobal('window', {
    toto: { whisperSherpaFeed, whisperTierState: async () => ({ ready: true }), whisperTierInstall: vi.fn() }
  })
  const calls = { setReadyNow: vi.fn(), onLoading: vi.fn(), onReady: vi.fn(), onFail: vi.fn(), pump: vi.fn() }
  const done = bootWhisperSherpaSession({ language: 'French', isOpen, ...calls })
  return { done, whisperSherpaFeed, ...calls, loaded: () => loaded(), failed: (e: Error) => failed(e) }
}

describe('a Whisper model is loaded when Listen starts, not at the first words', () => {
  it('asks for the load with an empty preview window and stays loading until it is in', async () => {
    const s = start()
    await vi.waitFor(() => expect(s.whisperSherpaFeed).toHaveBeenCalledTimes(1))
    const [audio, speaker, startedAt, partial, language] = s.whisperSherpaFeed.mock.calls[0]!
    expect([(audio as Float32Array).length, speaker, startedAt, partial, language]).toEqual([
      0,
      'you',
      undefined,
      true,
      'French'
    ])
    expect(s.onReady).not.toHaveBeenCalled()
    expect(s.setReadyNow).not.toHaveBeenCalledWith(true)
    s.loaded()
    await s.done
    expect(s.onReady).toHaveBeenCalledTimes(1)
    expect(s.pump).toHaveBeenCalledTimes(1)
  })

  it('starts anyway when the load ahead of time fails: the first window loads it', async () => {
    const s = start()
    await vi.waitFor(() => expect(s.whisperSherpaFeed).toHaveBeenCalled())
    s.failed(new Error('helper timed out'))
    await s.done
    expect(s.onReady).toHaveBeenCalledTimes(1)
    expect(s.onFail).not.toHaveBeenCalled()
  })

  it('lets go at once when the meeting ends during the load', async () => {
    let open = true
    const s = start(() => open)
    await vi.waitFor(() => expect(s.whisperSherpaFeed).toHaveBeenCalled())
    open = false
    await s.done
    expect(s.onReady).not.toHaveBeenCalled()
    expect(s.setReadyNow).not.toHaveBeenCalledWith(true)
  })
})
