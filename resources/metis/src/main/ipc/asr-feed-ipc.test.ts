import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '@shared/ipc'
import { readModuleSource } from '../../test-helpers/module-source'

type Feed = (event: IpcMainInvokeEvent, payload: unknown) => Promise<unknown>

function event(): IpcMainInvokeEvent {
  return { sender: { id: 7 } } as unknown as IpcMainInvokeEvent
}

function speech(): Float32Array {
  return Float32Array.from([0.2, -0.2, 0.2, -0.2])
}

function delay<T>(ms: number, value: T): Promise<T> {
  return new Promise((resolve) => {
    setTimeout(() => resolve(value), ms)
  })
}

async function loadFeeds(overrides: Record<string, unknown> = {}) {
  const { registerAsrFeedIpc } = await import('./asr-feed-ipc')
  const handlers = new Map<string, Feed>()
  const deps = {
    ipcMain: {
      handle: (channel: string, handler: unknown) => {
        handlers.set(channel, handler as Feed)
      }
    } as unknown as Pick<IpcMain, 'handle'>,
    assertMainWindow: vi.fn(),
    requireAuth: vi.fn(() => true),
    takeHotPath: vi.fn(() => true),
    parakeetTranscribe: vi.fn(async () => 'hello'),
    appleSpeechTranscribe: vi.fn(async () => 'hello'),
    appleSpeechLocale: vi.fn(() => 'en-US'),
    getSettings: vi.fn(() => ({ asrLanguage: 'auto' })),
    captureLiveSpeakerKey: vi.fn(() => 'live:1'),
    labelThemAudio: vi.fn(async () => ({ name: 'Speaker 1' })),
    observeOperatorAudio: vi.fn(async () => undefined),
    ...overrides
  }
  registerAsrFeedIpc(deps)
  const feed = (channel: string): Feed => {
    const found = handlers.get(channel)
    if (!found) throw new Error(`missing ${channel}`)
    return found
  }
  return { deps, feed }
}

describe('asr feed handlers', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('overlaps a 200ms decode with a 200ms embedding so the reply settles before 300ms', async () => {
    vi.useFakeTimers()
    const { feed, deps } = await loadFeeds({
      parakeetTranscribe: vi.fn(() => delay(200, 'hello')),
      labelThemAudio: vi.fn(() => delay(200, { name: 'Speaker 1' }))
    })
    let settled = false
    const pending = feed(IPC.parakeetFeed)(event(), {
      samples: speech(),
      speaker: 'them',
      startedAt: 1
    }).then((value) => {
      settled = true
      return value
    })
    await vi.advanceTimersByTimeAsync(250)
    expect(settled).toBe(true)
    await expect(pending).resolves.toEqual({ text: 'hello', name: 'Speaker 1' })
    expect(deps.labelThemAudio).toHaveBeenCalledOnce()
    expect(deps.parakeetTranscribe).toHaveBeenCalledOnce()
  })

  it('still returns an empty speaker name on a final window', async () => {
    const { feed } = await loadFeeds({
      labelThemAudio: vi.fn(async () => ({ name: '' }))
    })
    await expect(
      feed(IPC.parakeetFeed)(event(), { samples: speech(), speaker: 'them', startedAt: 1 })
    ).resolves.toEqual({ text: 'hello', name: '' })
    await expect(
      feed(IPC.appleSpeechFeed)(event(), { samples: speech(), speaker: 'them', startedAt: 1 })
    ).resolves.toEqual({ text: 'hello', name: '' })
  })

  it('returns echo and drops the text when the label says the window is operator bleed', async () => {
    vi.useFakeTimers()
    const { feed } = await loadFeeds({
      parakeetTranscribe: vi.fn(() => delay(200, 'secret words')),
      labelThemAudio: vi.fn(() => delay(200, { echo: true, name: 'Speaker 1' }))
    })
    let settled = false
    const pending = feed(IPC.parakeetFeed)(event(), { samples: speech(), speaker: 'them', startedAt: 1 }).then(
      (value) => {
        settled = true
        return value
      }
    )
    await vi.advanceTimersByTimeAsync(250)
    expect(settled).toBe(true)
    await expect(pending).resolves.toEqual({ text: '', echo: true })
  })

  it('keeps the transcript when speaker labeling rejects', async () => {
    const { feed } = await loadFeeds({
      labelThemAudio: vi.fn(async () => {
        throw new Error('embed down')
      })
    })
    await expect(
      feed(IPC.parakeetFeed)(event(), { samples: speech(), speaker: 'them', startedAt: 1 })
    ).resolves.toEqual({ text: 'hello' })
    await expect(
      feed(IPC.appleSpeechFeed)(event(), { samples: speech(), speaker: 'them', startedAt: 1 })
    ).resolves.toEqual({ text: 'hello' })
  })

  it('embeds a final window when partial is false', async () => {
    const { feed, deps } = await loadFeeds()
    await expect(
      feed(IPC.parakeetFeed)(event(), { samples: speech(), speaker: 'them', startedAt: 1, partial: false })
    ).resolves.toEqual({ text: 'hello', name: 'Speaker 1' })
    expect(deps.labelThemAudio).toHaveBeenCalledOnce()
  })

  it('does not embed a partial window', async () => {
    const { feed, deps } = await loadFeeds()
    await expect(
      feed(IPC.parakeetFeed)(event(), { samples: speech(), speaker: 'them', startedAt: 1, partial: true })
    ).resolves.toEqual({ text: 'hello' })
    await expect(
      feed(IPC.appleSpeechFeed)(event(), { samples: speech(), speaker: 'you', startedAt: 1, partial: true })
    ).resolves.toEqual({ text: 'hello' })
    await expect(
      feed(IPC.speakerEmbed)(event(), { samples: speech(), speaker: 'them', startedAt: 1, partial: true })
    ).resolves.toEqual({})
    expect(deps.labelThemAudio).not.toHaveBeenCalled()
    expect(deps.observeOperatorAudio).not.toHaveBeenCalled()
  })

  it('does not wait for operator observation before replying', async () => {
    vi.useFakeTimers()
    const { feed, deps } = await loadFeeds({
      parakeetTranscribe: vi.fn(() => delay(200, 'you said')),
      observeOperatorAudio: vi.fn(() => new Promise<void>(() => undefined))
    })
    let settled = false
    const pending = feed(IPC.parakeetFeed)(event(), { samples: speech(), speaker: 'you', startedAt: 1 }).then(
      (value) => {
        settled = true
        return value
      }
    )
    await vi.advanceTimersByTimeAsync(250)
    expect(settled).toBe(true)
    await expect(pending).resolves.toEqual({ text: 'you said' })
    expect(deps.observeOperatorAudio).toHaveBeenCalledOnce()
  })

  it('keeps the reply when operator observation rejects', async () => {
    const { feed } = await loadFeeds({
      observeOperatorAudio: vi.fn(async () => {
        throw new Error('embed failed')
      })
    })
    await expect(
      feed(IPC.appleSpeechFeed)(event(), { samples: speech(), speaker: 'you', startedAt: 1 })
    ).resolves.toEqual({ text: 'hello' })
    await expect(
      feed(IPC.speakerEmbed)(event(), { samples: speech(), speaker: 'you', startedAt: 1 })
    ).resolves.toEqual({})
  })

  it('captures the live key before decode so a later meeting cannot steal the window', async () => {
    let release!: (text: string) => void
    const held = new Promise<string>((resolve) => {
      release = resolve
    })
    const keys: Array<string | null> = []
    const { feed } = await loadFeeds({
      captureLiveSpeakerKey: vi.fn(() => {
        const key = keys.length === 0 ? 'live:100' : 'live:200'
        keys.push(key)
        return key
      }),
      parakeetTranscribe: vi.fn(() => held),
      labelThemAudio: vi.fn(async (_samples: Float32Array, key: string) => ({ name: key }))
    })
    const pending = feed(IPC.parakeetFeed)(event(), { samples: speech(), speaker: 'them', startedAt: 100 })
    await Promise.resolve()
    expect(keys).toEqual(['live:100'])
    release('meeting A')
    await expect(pending).resolves.toEqual({ text: 'meeting A', name: 'live:100' })
  })

  it.each(['parakeetFeed', 'appleSpeechFeed'] as const)(
    '%s refuses a bad sender, a signed-out caller, a full hot path, and an oversized buffer before decode',
    async (channel) => {
      const order: string[] = []
      const { feed, deps } = await loadFeeds({
        assertMainWindow: vi.fn(() => {
          order.push('assert')
        }),
        requireAuth: vi.fn(() => {
          order.push('auth')
          return true
        }),
        takeHotPath: vi.fn(() => {
          order.push('hot')
          return true
        })
      })
      const run = feed(IPC[channel])
      deps.assertMainWindow.mockImplementationOnce(() => {
        throw new Error('wrong-window')
      })
      await expect(run(event(), { samples: speech(), speaker: 'them' })).rejects.toThrow(/wrong-window/)
      expect(deps.requireAuth).not.toHaveBeenCalled()

      deps.requireAuth.mockReturnValueOnce(false)
      await expect(run(event(), { samples: speech(), speaker: 'them' })).resolves.toBe('')
      deps.takeHotPath.mockReturnValueOnce(false)
      await expect(run(event(), { samples: speech(), speaker: 'them' })).resolves.toBe('')
      await expect(run(event(), { samples: [0.1], speaker: 'them' })).resolves.toBe('')
      await expect(run(event(), null)).resolves.toBe('')
      const huge = new Float32Array(16_000 * 30 + 1)
      await expect(run(event(), { samples: huge, speaker: 'them' })).resolves.toBe('')
      expect(deps.parakeetTranscribe).not.toHaveBeenCalled()
      expect(deps.appleSpeechTranscribe).not.toHaveBeenCalled()
      expect(order[0]).toBe('assert')
      expect(order.indexOf('assert')).toBeLessThan(order.indexOf('auth'))
      expect(order.indexOf('auth')).toBeLessThan(order.indexOf('hot'))
    }
  )

  it('speaker embed degrades to an empty result when labeling rejects', async () => {
    const { feed } = await loadFeeds({
      labelThemAudio: vi.fn(async () => {
        throw new Error('embed down')
      })
    })
    await expect(
      feed(IPC.speakerEmbed)(event(), { samples: speech(), speaker: 'them', startedAt: 1 })
    ).resolves.toEqual({})
  })

  it('speaker embed keeps the empty shape, the size cap, and echo without a hot-path bucket', async () => {
    const { feed, deps } = await loadFeeds({
      labelThemAudio: vi.fn(async () => ({ echo: true }))
    })
    const embed = feed(IPC.speakerEmbed)
    deps.requireAuth.mockReturnValueOnce(false)
    await expect(embed(event(), { samples: speech(), speaker: 'them' })).resolves.toEqual({})
    await expect(embed(event(), { samples: new Float32Array(16_000 * 30 + 1), speaker: 'them' })).resolves.toEqual({})
    await expect(embed(event(), { samples: speech(), speaker: 'them', startedAt: 1 })).resolves.toEqual({
      echo: true
    })
    expect(deps.takeHotPath).not.toHaveBeenCalled()
  })

  it('names a final THEM window and passes the Apple locale through', async () => {
    const { feed, deps } = await loadFeeds()
    await expect(
      feed(IPC.appleSpeechFeed)(event(), { samples: speech(), speaker: 'them', startedAt: 4 })
    ).resolves.toEqual({ text: 'hello', name: 'Speaker 1' })
    expect(deps.appleSpeechLocale).toHaveBeenCalledWith('auto')
    expect(deps.appleSpeechTranscribe).toHaveBeenCalledWith(expect.any(Float32Array), 'en-US')
  })

  it('passes a French session or detection and drops a junk tag', async () => {
    const french = await loadFeeds({ getSettings: vi.fn(() => ({ asrLanguage: 'French' })) })
    await french.feed(IPC.parakeetFeed)(event(), { samples: speech(), speaker: 'them', startedAt: 1 })
    expect(french.deps.parakeetTranscribe).toHaveBeenCalledWith(expect.any(Float32Array), { language: 'fr' })

    const junk = await loadFeeds({ getSettings: vi.fn(() => ({ asrLanguage: 'en' })) })
    await junk.feed(IPC.parakeetFeed)(event(), {
      samples: speech(),
      speaker: 'them',
      startedAt: 1,
      language: 'fr\nno'
    })
    expect(junk.deps.parakeetTranscribe).toHaveBeenCalledWith(expect.any(Float32Array), undefined)

    const detected = await loadFeeds({ getSettings: vi.fn(() => ({ asrLanguage: 'en' })) })
    await detected.feed(IPC.parakeetFeed)(event(), {
      samples: speech(),
      speaker: 'them',
      startedAt: 1,
      language: 'fr'
    })
    expect(detected.deps.parakeetTranscribe).toHaveBeenCalledWith(expect.any(Float32Array), { language: 'fr' })
  })

  it('does not log, branch on platform, or dynamically import', () => {
    const { text } = readModuleSource(__dirname, './asr-feed-ipc')
    expect(text).not.toMatch(/console\.|mainLog|auditLog|fetch\(|import\(/)
    expect(text).not.toMatch(/process\.platform/)
    expect(text).toMatch(/takeHotPath\('asr-feed'\)/)
    expect(text).toMatch(/16_000 \* 30/)
    expect(text).toMatch(/if \(label\?\.echo\) return \{ text: '', echo: true \}/)
    expect(text).toMatch(/if \(label\?\.echo\) return \{ echo: true/)
  })
})
