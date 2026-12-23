import { afterEach, describe, expect, it, vi } from 'vitest'
import { bootCohereSherpaSession } from './listen-cohere-sherpa'

afterEach(() => {
  vi.unstubAllGlobals()
})

/** A downloaded model that is not in memory yet: `loaded` settles when the helper has it. */
function start(isOpen: () => boolean = () => true) {
  let loaded!: () => void
  const cohereSherpaFeed = vi.fn(
    (..._args: unknown[]) =>
      new Promise<string>((resolve) => {
        loaded = () => resolve('')
      })
  )
  vi.stubGlobal('window', {
    toto: { cohereSherpaFeed, whisperTierState: async () => ({ cohere: { ready: true } }), whisperTierInstall: vi.fn() }
  })
  const calls = { setReadyNow: vi.fn(), onLoading: vi.fn(), onReady: vi.fn(), onFail: vi.fn(), pump: vi.fn() }
  const done = bootCohereSherpaSession({ language: 'French', isOpen, ...calls })
  return { done, cohereSherpaFeed, ...calls, loaded: () => loaded() }
}

describe('a Cohere model is loaded when Listen starts, not at the first words', () => {
  it('asks for the load with an empty preview window and stays loading until it is in', async () => {
    const s = start()
    await vi.waitFor(() => expect(s.cohereSherpaFeed).toHaveBeenCalledTimes(1))
    const [audio, speaker, startedAt, partial, language] = s.cohereSherpaFeed.mock.calls[0]!
    expect([(audio as Float32Array).length, speaker, startedAt, partial, language]).toEqual([
      0,
      'you',
      undefined,
      true,
      'French'
    ])
    expect(s.onReady).not.toHaveBeenCalled()
    s.loaded()
    await s.done
    expect(s.onReady).toHaveBeenCalledTimes(1)
  })

  it('lets go at once when the meeting ends during the load', async () => {
    let open = true
    const s = start(() => open)
    await vi.waitFor(() => expect(s.cohereSherpaFeed).toHaveBeenCalled())
    open = false
    await s.done
    expect(s.onReady).not.toHaveBeenCalled()
  })
})
