// Wires the main feed to the renderer pump. A main test cannot import the pump: that
// crosses the layer ratchet and pulls DOM types into the node test typecheck.
import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '@shared/ipc'
import type { TranscriptLine } from '@shared/ipc'
import { registerAsrFeedIpc } from '../src/main/ipc/asr-feed-ipc'
import { createListenDecodePump } from '../src/renderer/src/lib/listen-decode-pump'
import { createListenTranscriptPipeline } from '../src/renderer/src/lib/listen-transcript-pipeline'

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

function loadFeeds(label: () => Promise<unknown>) {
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
    getSettings: vi.fn(() => ({ asrLanguage: 'en', speakerId: { enabled: true } })),
    captureLiveSpeakerKey: vi.fn(() => 'live:1'),
    labelThemAudio: vi.fn(label),
    observeOperatorAudio: vi.fn(async () => undefined)
  }
  registerAsrFeedIpc(deps)
  const feed = (channel: string): Feed => {
    const found = handlers.get(channel)
    if (!found) throw new Error(`missing ${channel}`)
    return found
  }
  return { deps, feed }
}

describe('one label promise per them window', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  async function driveThem(options: { engine?: 'parakeet' | 'apple'; count?: number; label: () => Promise<unknown> }) {
    vi.useFakeTimers()
    const engine = options.engine ?? 'parakeet'
    const count = options.count ?? 1
    const { feed, deps } = loadFeeds(options.label)
    const host = {
      engineRef: { current: engine },
      readyNow: () => true,
      sessionEpochRef: { current: 4 },
      queue: { current: [] as Array<Record<string, unknown>> },
      busy: { current: false },
      parakeetFailures: { current: 0 },
      parakeetEmptyRunRef: { current: 0 },
      setState: vi.fn(),
      beginProvisional: vi.fn(),
      clearProvisional: vi.fn(),
      commitLine: vi.fn(() => 90),
      dropProvisionalSpeaker: vi.fn(),
      attachSpeakerName: vi.fn(),
      dropCommittedLine: vi.fn()
    }
    const channel = engine === 'apple' ? IPC.appleSpeechFeed : IPC.parakeetFeed
    const results: Array<{ pending?: Promise<unknown> }> = []
    const invoke = async (samples: Float32Array, speaker: string, startedAt?: number, partial?: boolean) => {
      const result = (await feed(channel)(event(), {
        samples,
        speaker,
        startedAt,
        ...(partial ? { partial: true } : {})
      })) as { pending?: Promise<unknown> }
      results.push(result)
      return result
    }
    const speakerEmbed = vi.fn((samples: Float32Array, speaker: string, startedAt?: number) =>
      feed(IPC.speakerEmbed)(event(), { samples, speaker, startedAt })
    )
    vi.stubGlobal('window', { toto: { parakeetFeed: invoke, appleSpeechFeed: invoke, speakerEmbed } })
    const decode = createListenDecodePump(() => host)
    for (let i = 0; i < count; i += 1) {
      host.queue.current.push({ audio: speech(), speaker: 'them', partial: false, startedAt: i + 1 })
    }
    decode.pump()
    return { host, deps, results, speakerEmbed }
  }

  it('drops one them window when the same label resolves echo after the warming budget', async () => {
    const { host, deps, results, speakerEmbed } = await driveThem({
      label: () => delay(2_000, { echo: true })
    })
    await vi.advanceTimersByTimeAsync(1_600)
    expect(results[0]?.pending).toBeInstanceOf(Promise)
    expect(host.commitLine).toHaveBeenCalledWith('hello', 'them', 'Speaker separation is warming up', false)
    expect(deps.labelThemAudio).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(500)
    expect(host.dropCommittedLine).toHaveBeenCalledWith(90)
    expect(host.attachSpeakerName).not.toHaveBeenCalled()
    expect(deps.labelThemAudio).toHaveBeenCalledTimes(1)
    expect(speakerEmbed).not.toHaveBeenCalled()
  })

  it('shows the roster name from the same label after the warming budget', async () => {
    const { host, deps, speakerEmbed } = await driveThem({
      label: () => delay(2_000, { name: 'Speaker 2', displayName: 'Nia Moss' })
    })
    await vi.advanceTimersByTimeAsync(1_600)
    expect(deps.labelThemAudio).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(500)
    expect(host.attachSpeakerName).toHaveBeenCalledWith(90, 'Nia Moss')
    expect(host.dropCommittedLine).not.toHaveBeenCalled()
    expect(deps.labelThemAudio).toHaveBeenCalledTimes(1)
    expect(speakerEmbed).not.toHaveBeenCalled()
  })

  it('keeps nine overlapping them windows on one label call each while they are pending', async () => {
    const { deps, speakerEmbed } = await driveThem({
      count: 9,
      label: () => new Promise(() => undefined)
    })
    for (let i = 0; i < 9; i += 1) await vi.advanceTimersByTimeAsync(1_600)
    expect(deps.labelThemAudio).toHaveBeenCalledTimes(9)
    expect(speakerEmbed).not.toHaveBeenCalled()
  })

  it('keeps Speaker N when a null embed says separation is unavailable', async () => {
    const { feed } = loadFeeds(async () => null)
    const embed = (await feed(IPC.speakerEmbed)(event(), {
      samples: speech(),
      speaker: 'them',
      startedAt: 1
    })) as { name?: string }
    expect(embed.name).toBe('Speaker separation unavailable')

    const lines: TranscriptLine[] = []
    const host: Record<string, unknown> = {}
    host.linesRef = { current: lines }
    host.setLines = (next: TranscriptLine[]) => {
      lines.splice(0, lines.length, ...next)
      ;(host.linesRef as { current: TranscriptLine[] }).current = lines
    }
    host.themRunRef = { current: '' }
    host.repeatRunRef = { current: { key: '', speaker: '', count: 0 } }
    host.provisionalRef = { current: null }
    host.onQRef = { current: undefined }
    host.cloudSttFinalizingRef = { current: false }
    host.cloudSegmentLinesRef = { current: new Map() }
    host.sessionStartedAtRef = { current: undefined }
    host.liveNow = () => true
    const pipeline = createListenTranscriptPipeline(() => host)
    const named = pipeline.commitLine('hello from the room', 'them', 'Speaker 2')
    expect(named).not.toBeNull()
    pipeline.attachSpeakerName(named as number, embed.name as string)
    expect(lines.find((line) => line.t === named)?.name).toBe('Speaker 2')
    expect(pipeline.linesForSave().find((line) => line.t === named)?.name).toBe('Speaker 2')

    const blank = pipeline.commitLine('second voice in the room', 'them')
    expect(blank).not.toBeNull()
    pipeline.attachSpeakerName(blank as number, embed.name as string)
    expect(lines.find((line) => line.t === blank)?.name).toBe('Speaker separation unavailable')

    const warming = pipeline.commitLine('third voice in the room', 'them', 'Speaker separation is warming up')
    expect(warming).not.toBeNull()
    pipeline.attachSpeakerName(warming as number, embed.name as string)
    expect(lines.find((line) => line.t === warming)?.name).toBe('Speaker separation unavailable')

    const held = pipeline.commitLine('fourth voice in the room', 'them', 'Speaker 2')
    expect(held).not.toBeNull()
    pipeline.attachSpeakerName(held as number, 'Speaker separation is warming up')
    expect(lines.find((line) => line.t === held)?.name).toBe('Speaker 2')

    const roster = pipeline.commitLine('fifth voice in the room', 'them', 'Speaker 2')
    expect(roster).not.toBeNull()
    pipeline.attachSpeakerName(roster as number, 'Nia Moss')
    expect(lines.find((line) => line.t === roster)?.name).toBe('Nia Moss')

    const unknown = pipeline.commitLine('sixth voice in the room', 'them', 'Unknown speaker 1')
    expect(unknown).not.toBeNull()
    pipeline.attachSpeakerName(unknown as number, embed.name as string)
    expect(lines.find((line) => line.t === unknown)?.name).toBe('Unknown speaker 1')

    const confirmed = pipeline.commitLine('seventh voice in the room', 'them', 'Nia Moss')
    expect(confirmed).not.toBeNull()
    pipeline.attachSpeakerName(confirmed as number, embed.name as string)
    expect(lines.find((line) => line.t === confirmed)?.name).toBe('Nia Moss')
  })

  it('sets unavailable when the same label throws after the warming budget', async () => {
    const { host, deps, speakerEmbed } = await driveThem({
      engine: 'apple',
      label: () =>
        new Promise((_, reject) => {
          setTimeout(() => reject(new Error('model missing')), 2_000)
        })
    })
    await vi.advanceTimersByTimeAsync(1_600)
    await vi.advanceTimersByTimeAsync(500)
    expect(host.attachSpeakerName).toHaveBeenCalledWith(90, 'Speaker separation unavailable')
    expect(deps.labelThemAudio).toHaveBeenCalledTimes(1)
    expect(speakerEmbed).not.toHaveBeenCalled()
  })
})
