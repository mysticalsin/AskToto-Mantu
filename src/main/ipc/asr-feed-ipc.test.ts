import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '@shared/ipc'
import { transcriptDisplayName } from '@shared/speaker-names'
import { readModuleSource } from '../../test-helpers/module-source'
import { noteRecording } from '../features/live-coach/recording-session'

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
    vi.unstubAllGlobals()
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
    await expect(feed(IPC.speakerEmbed)(event(), { samples: speech(), speaker: 'you', startedAt: 1 })).resolves.toEqual(
      {}
    )
  })

  const cancelled = (): Error =>
    Object.assign(new Error('Parakeet processing was cancelled.'), { name: 'ParakeetCancelledError' })
  const window = { samples: speech(), speaker: 'you', startedAt: 1 }

  // Main's recording goes off at Stop, and the last words are still fed after that.
  it('answers a cancelled decode of an ended meeting with no words, not with an error', async () => {
    noteRecording(true, 0, 1)
    noteRecording(false)
    const { feed } = await loadFeeds({
      parakeetTranscribe: vi.fn(async () => {
        throw cancelled()
      })
    })
    await expect(feed(IPC.parakeetFeed)(event(), window)).resolves.toEqual({ text: '' })
  })

  // A model removed mid-meeting, or a dictation: the caller still waits for the words and tries again.
  it.each([
    ['of a meeting that still runs', 1],
    ['of a window that is no meeting window', 999]
  ])('keeps a cancelled decode %s a failure', async (_case, startedAt) => {
    noteRecording(true, 0, 1)
    const { feed } = await loadFeeds({
      parakeetTranscribe: vi.fn(async () => {
        throw cancelled()
      })
    })
    await expect(feed(IPC.parakeetFeed)(event(), { ...window, startedAt })).rejects.toMatchObject({
      name: 'ParakeetCancelledError'
    })
    noteRecording(false)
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

  it.each([
    'parakeetFeed',
    'appleSpeechFeed'
  ] as const)('%s refuses a bad sender, a signed-out caller, a full hot path, and an oversized buffer before decode', async (channel) => {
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
  })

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

  it('keeps two system voices distinct and shows a roster name when one is bound', async () => {
    const { feed } = await loadFeeds({
      getSettings: vi.fn(() => ({ asrLanguage: 'en', speakerId: { enabled: true } })),
      labelThemAudio: vi
        .fn()
        .mockResolvedValueOnce({ name: 'Speaker 1', displayName: 'Nia Moss' })
        .mockResolvedValueOnce({ name: 'Speaker 2' })
    })
    const first = await feed(IPC.parakeetFeed)(event(), { samples: speech(), speaker: 'them', startedAt: 1 })
    const second = await feed(IPC.appleSpeechFeed)(event(), { samples: speech(), speaker: 'them', startedAt: 2 })
    expect(first).toMatchObject({ text: 'hello', name: 'Nia Moss' })
    expect(second).toMatchObject({ text: 'hello', name: 'Speaker 2' })
    expect(first).not.toMatchObject({ name: second && (second as { name?: string }).name })
    expect(transcriptDisplayName({ speaker: 'them', name: (first as { name?: string }).name })).toBe('Nia Moss')
    expect(transcriptDisplayName({ speaker: 'them', name: (second as { name?: string }).name })).toBe('Speaker 2')
  })

  it('says speaker separation is unavailable instead of leaving both voices as Them', async () => {
    const { feed } = await loadFeeds({
      getSettings: vi.fn(() => ({ asrLanguage: 'en', speakerId: { enabled: true } })),
      labelThemAudio: vi.fn(async () => null)
    })
    const first = await feed(IPC.parakeetFeed)(event(), { samples: speech(), speaker: 'them', startedAt: 1 })
    const second = await feed(IPC.appleSpeechFeed)(event(), { samples: speech(), speaker: 'them', startedAt: 2 })
    for (const result of [first, second]) {
      expect(result).toMatchObject({
        text: 'hello',
        name: 'Speaker separation unavailable',
        separation: 'unavailable'
      })
      expect(transcriptDisplayName({ speaker: 'them', name: (result as { name?: string }).name })).not.toBe('Them')
    }
  })

  it('returns the transcript while a cold embedding is still loading', async () => {
    vi.useFakeTimers()
    const { feed } = await loadFeeds({
      getSettings: vi.fn(() => ({ asrLanguage: 'en', speakerId: { enabled: true } })),
      parakeetTranscribe: vi.fn(() => delay(40, 'hello')),
      labelThemAudio: vi.fn(() => new Promise(() => undefined))
    })
    let settled = false
    const pending = feed(IPC.parakeetFeed)(event(), { samples: speech(), speaker: 'them', startedAt: 1 }).then(
      (value) => {
        settled = true
        return value
      }
    )
    await vi.advanceTimersByTimeAsync(1_600)
    expect(settled).toBe(true)
    await expect(pending).resolves.toMatchObject({
      text: 'hello',
      name: 'Speaker separation is warming up',
      separation: 'warming'
    })
  })

  it('clones a warming result for IPC and waits on the same label', async () => {
    vi.useFakeTimers()
    const { feed, deps } = await loadFeeds({
      getSettings: vi.fn(() => ({ asrLanguage: 'en', speakerId: { enabled: true } })),
      labelThemAudio: vi.fn(() => delay(2_000, { name: 'Speaker 2', displayName: 'Nia Moss' }))
    })
    const pending = feed(IPC.parakeetFeed)(event(), { samples: speech(), speaker: 'them', startedAt: 1 })
    await vi.advanceTimersByTimeAsync(1_600)
    const result = (await pending) as { labelToken?: number; pending?: unknown; name?: string }
    const cloned = structuredClone(result)
    expect(cloned.pending).toBeUndefined()
    expect(typeof cloned.labelToken).toBe('number')
    expect(result.pending).toBeInstanceOf(Promise)
    const waited = feed(IPC.speakerEmbed)(event(), { labelToken: cloned.labelToken })
    await vi.advanceTimersByTimeAsync(500)
    await expect(waited).resolves.toEqual({ name: 'Speaker 2', displayName: 'Nia Moss' })
    expect(deps.labelThemAudio).toHaveBeenCalledTimes(1)
  })

  it('keeps a roster name when the display name is blank, numeric, or the notice text', async () => {
    const { feed } = await loadFeeds({
      getSettings: vi.fn(() => ({ asrLanguage: 'en', speakerId: { enabled: true } })),
      labelThemAudio: vi
        .fn()
        .mockResolvedValueOnce({ name: 'Speaker 1', displayName: 4 })
        .mockResolvedValueOnce({ name: 'Speaker 2', displayName: 'Speaker separation is warming up' })
        .mockResolvedValueOnce({ name: '  Speaker 3  ', displayName: '  Nia Moss  ' })
        .mockResolvedValueOnce({ name: 7 })
    })
    const call = (startedAt: number) =>
      feed(IPC.parakeetFeed)(event(), { samples: speech(), speaker: 'them', startedAt })
    await expect(call(1)).resolves.toMatchObject({ text: 'hello', name: 'Speaker 1' })
    await expect(call(2)).resolves.toMatchObject({ text: 'hello', name: 'Speaker 2' })
    await expect(call(3)).resolves.toMatchObject({ text: 'hello', name: 'Nia Moss' })
    await expect(call(4)).resolves.toMatchObject({
      text: 'hello',
      name: 'Speaker separation unavailable',
      separation: 'unavailable'
    })
  })

  it('leaves a late label off the warming payload and skips partials', async () => {
    vi.useFakeTimers()
    let release: (value: { name: string }) => void = () => undefined
    const { feed, deps } = await loadFeeds({
      getSettings: vi.fn(() => ({ asrLanguage: 'en', speakerId: { enabled: true } })),
      parakeetTranscribe: vi.fn(() => delay(40, 'hello')),
      labelThemAudio: vi.fn(
        () =>
          new Promise<{ name: string }>((resolve) => {
            release = resolve
          })
      )
    })
    const pending = feed(IPC.parakeetFeed)(event(), { samples: speech(), speaker: 'them', startedAt: 1 })
    await vi.advanceTimersByTimeAsync(1_600)
    const warming = await pending
    expect(warming).toMatchObject({ name: 'Speaker separation is warming up', separation: 'warming' })
    release({ name: 'Speaker 9' })
    await vi.advanceTimersByTimeAsync(0)
    expect(warming).toMatchObject({ name: 'Speaker separation is warming up' })

    deps.labelThemAudio.mockImplementation(() => new Promise(() => undefined))
    let settled = false
    const partial = feed(IPC.parakeetFeed)(event(), {
      samples: speech(),
      speaker: 'them',
      startedAt: 2,
      partial: true
    }).then((value) => {
      settled = true
      return value
    })
    await vi.advanceTimersByTimeAsync(40)
    expect(settled).toBe(true)
    await expect(partial).resolves.toEqual({ text: 'hello' })
    expect(deps.labelThemAudio).toHaveBeenCalledTimes(1)
  })

  it('returns the roster name from the follow-up embed tap', async () => {
    const { feed } = await loadFeeds({
      getSettings: vi.fn(() => ({ asrLanguage: 'en', speakerId: { enabled: true } })),
      labelThemAudio: vi.fn(async () => ({ name: 'Speaker 1', displayName: 'Nia Moss' }))
    })
    await expect(
      feed(IPC.speakerEmbed)(event(), { samples: speech(), speaker: 'them', startedAt: 1 })
    ).resolves.toEqual({ name: 'Nia Moss', cluster: 'Speaker 1' })
  })

  it('keeps the voice key when the visible label is Speaker A', async () => {
    const settings = () => ({ asrLanguage: 'en', speakerId: { enabled: true } })
    const them = { samples: speech(), speaker: 'them', startedAt: 1 }
    const { feed } = await loadFeeds({
      getSettings: vi.fn(settings),
      labelThemAudio: vi.fn(async () => ({ name: 'Speaker 1', displayName: 'Speaker A' })),
      parakeetTranscribe: vi.fn(async () => 'hello'),
      appleSpeechTranscribe: vi.fn(async () => 'hello')
    })
    await expect(feed(IPC.speakerEmbed)(event(), them)).resolves.toEqual({
      name: 'Speaker A',
      cluster: 'Speaker 1'
    })
    await expect(feed(IPC.parakeetFeed)(event(), them)).resolves.toEqual({
      text: 'hello',
      name: 'Speaker A',
      cluster: 'Speaker 1'
    })
    await expect(feed(IPC.appleSpeechFeed)(event(), them)).resolves.toEqual({
      text: 'hello',
      name: 'Speaker A',
      cluster: 'Speaker 1'
    })

    const you = await loadFeeds({
      getSettings: vi.fn(settings),
      labelThemAudio: vi.fn(async () => ({ name: 'Speaker 1', displayName: 'You' }))
    })
    const youRes = await you.feed(IPC.speakerEmbed)(event(), them)
    expect(youRes).toEqual({ name: 'You' })
    expect(youRes).not.toHaveProperty('cluster')

    const themLabel = await loadFeeds({
      getSettings: vi.fn(settings),
      labelThemAudio: vi.fn(async () => ({ name: 'Speaker 1', displayName: 'Them' }))
    })
    const themRes = await themLabel.feed(IPC.speakerEmbed)(event(), them)
    expect(themRes).toEqual({ name: 'Them' })
    expect(themRes).not.toHaveProperty('cluster')

    const notice = await loadFeeds({
      getSettings: vi.fn(settings),
      labelThemAudio: vi.fn(async () => ({ name: 'Speaker separation unavailable' }))
    })
    const noticeRes = await notice.feed(IPC.speakerEmbed)(event(), them)
    expect(noticeRes).toEqual({ name: 'Speaker separation unavailable', separation: 'unavailable' })
    expect(noticeRes).not.toHaveProperty('cluster')
  })

  it('keeps silence unlabeled and turns a thrown embed into the unavailable notice', async () => {
    const { feed } = await loadFeeds({
      getSettings: vi.fn(() => ({ asrLanguage: 'en', speakerId: { enabled: true } })),
      parakeetTranscribe: vi.fn(async () => ''),
      labelThemAudio: vi.fn(async () => null)
    })
    await expect(
      feed(IPC.parakeetFeed)(event(), { samples: speech(), speaker: 'them', startedAt: 1 })
    ).resolves.toEqual({ text: '' })
    const thrown = await loadFeeds({
      getSettings: vi.fn(() => ({ asrLanguage: 'en', speakerId: { enabled: true } })),
      labelThemAudio: vi.fn(async () => {
        throw new Error('model missing')
      })
    })
    await expect(
      thrown.feed(IPC.parakeetFeed)(event(), { samples: speech(), speaker: 'them', startedAt: 2 })
    ).resolves.toMatchObject({ text: 'hello', name: 'Speaker separation unavailable', separation: 'unavailable' })
    await expect(
      thrown.feed(IPC.speakerEmbed)(event(), { samples: speech(), speaker: 'them', startedAt: 2 })
    ).resolves.toMatchObject({ name: 'Speaker separation unavailable', separation: 'unavailable' })
  })

  it('keeps a bare Them transcript when speaker identification is turned off', async () => {
    const { feed } = await loadFeeds({
      getSettings: vi.fn(() => ({ asrLanguage: 'en', speakerId: { enabled: false } })),
      labelThemAudio: vi.fn(async () => null)
    })
    await expect(
      feed(IPC.parakeetFeed)(event(), { samples: speech(), speaker: 'them', startedAt: 1 })
    ).resolves.toEqual({ text: 'hello' })
  })

  it('names a final THEM window and passes the Apple locale through', async () => {
    const { feed, deps } = await loadFeeds()
    await expect(
      feed(IPC.appleSpeechFeed)(event(), { samples: speech(), speaker: 'them', startedAt: 4 })
    ).resolves.toEqual({ text: 'hello', name: 'Speaker 1' })
    expect(deps.appleSpeechLocale).toHaveBeenCalledWith('auto')
    expect(deps.appleSpeechTranscribe).toHaveBeenCalledWith(expect.any(Float32Array), 'en-US')
  })

  it('uses detected payload language for Apple Speech only when session asrLanguage is auto', async () => {
    const autoDetected = await loadFeeds({ getSettings: vi.fn(() => ({ asrLanguage: 'auto' })) })
    await autoDetected.feed(IPC.appleSpeechFeed)(event(), {
      samples: speech(),
      speaker: 'them',
      startedAt: 4,
      language: 'fr'
    })
    expect(autoDetected.deps.appleSpeechLocale).toHaveBeenCalledWith('fr')

    const pinnedSession = await loadFeeds({ getSettings: vi.fn(() => ({ asrLanguage: 'en' })) })
    await pinnedSession.feed(IPC.appleSpeechFeed)(event(), {
      samples: speech(),
      speaker: 'them',
      startedAt: 4,
      language: 'fr'
    })
    expect(pinnedSession.deps.appleSpeechLocale).toHaveBeenCalledWith('en')

    const blankPayload = await loadFeeds({ getSettings: vi.fn(() => ({ asrLanguage: 'auto' })) })
    await blankPayload.feed(IPC.appleSpeechFeed)(event(), {
      samples: speech(),
      speaker: 'them',
      startedAt: 4,
      language: '  '
    })
    expect(blankPayload.deps.appleSpeechLocale).toHaveBeenCalledWith('auto')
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
