import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '@shared/ipc'
import { computeLowResourceProfile } from '@shared/device-budget'

vi.mock('electron')
vi.mock('./logger', () => ({ auditLog: vi.fn(), mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { registerAsrFeedIpc } from './ipc/asr-feed-ipc'
import { configureMeetingQuiet, resetMeetingQuietForTests } from './infra/scheduler/meeting-quiet'
import { setVoiceNamesAfterStopForTests } from './speaker-after-stop'
import { refineLiveSavedSpeakersWithPyAnnote, type SpeakerPostStopDeps } from './speaker-post-stop-refine'
import { createLiveSpeakerSpool } from './live-speaker-spool'
import { noteScreenScores, resetScreenSpeakers } from './features/speaker-from-screen'

afterEach(() => {
  setVoiceNamesAfterStopForTests(undefined)
  resetMeetingQuietForTests()
})

describe('lowest tier: voices are named after Stop', () => {
  const feed = async (speaker: 'them' | 'you') => {
    const handlers = new Map<string, (e: unknown, p: unknown) => Promise<unknown>>()
    const deps = {
      ipcMain: { handle: (channel: string, fn: never) => handlers.set(channel, fn) },
      assertMainWindow: () => undefined,
      requireAuth: () => true,
      takeHotPath: () => true,
      parakeetTranscribe: async () => 'the renewal is due in May',
      appleSpeechTranscribe: async () => '',
      appleSpeechLocale: () => undefined,
      getSettings: () => ({ asrLanguage: 'en', speakerId: { enabled: true } }),
      captureLiveSpeakerKey: () => 'live:1',
      labelThemAudio: vi.fn(async () => null),
      observeOperatorAudio: vi.fn(async () => undefined)
    }
    registerAsrFeedIpc(deps as never)
    const result = await handlers.get(IPC.parakeetFeed)!({}, { samples: new Float32Array(16_000), speaker })
    return { result, deps }
  }

  it('a live line carries no name and no "separation unavailable" notice', async () => {
    setVoiceNamesAfterStopForTests(true)
    const { result, deps } = await feed('them')
    expect(result).toEqual({ text: 'the renewal is due in May' })
    // Still called: that is where the audio is kept for after Stop.
    expect(deps.labelThemAudio).toHaveBeenCalledTimes(1)
  })

  it('other PCs keep the notice when a voice cannot be told apart', async () => {
    setVoiceNamesAfterStopForTests(false)
    const { result } = await feed('them')
    expect(result).toMatchObject({ separation: 'unavailable' })
  })

  it('the pass after Stop does not run beside the next meeting', async () => {
    let listening = true
    const polls: Array<() => void> = []
    configureMeetingQuiet({
      listening: () => listening,
      strong: false,
      schedule: (run) => {
        polls.push(run)
      }
    })
    const diarizeAudio = vi.fn(async () => null)
    const done = refineLiveSavedSpeakersWithPyAnnote(
      {
        speakerIdProcessingEnabled: () => true,
        getSettings: () => ({}),
        safeMeetingBasename: (file: string) => file,
        requireAuth: () => true,
        getSpeakerId: () => ({ diarizeAudio }),
        releaseSpeakerEmbedding: async () => undefined,
        lowResourceProfile: computeLowResourceProfile(2, 4, 'win32')
      } as unknown as SpeakerPostStopDeps,
      'northwind.md',
      { pcm: new Float32Array(16_000), timeline: [] }
    )
    await new Promise((resolve) => setImmediate(resolve))
    expect(diarizeAudio).not.toHaveBeenCalled()
    listening = false
    for (const run of polls.splice(0)) run()
    await done
    expect(diarizeAudio).toHaveBeenCalledTimes(1)
  })

  // The small installer has no pass over the whole recording: diarizeAudio answers null there.
  const withoutWholePass = async (
    cores: number,
    ramGB: number,
    during: { read?: () => void; signedIn?: () => boolean } = {}
  ) => {
    const voices = new Map([
      [0.1, 'Speaker 1'],
      [0.2, 'Speaker 2'],
      [0.3, 'Speaker 3'],
      [0.5, 'Unknown speaker']
    ])
    const speakerId = {
      diarizeAudio: vi.fn(async () => null),
      createSession: vi.fn(() => true),
      labelSessionWindow: vi.fn(async (_key: string, samples: Float32Array) => {
        during.read?.()
        const name = voices.get(Math.round(samples[0] * 10) / 10)
        return name ? { name, source: 'cluster', similarity: 1 } : { name: '', echo: true }
      }),
      finalizeSessionByKey: vi.fn(() => new Map([['Speaker 3', 'Speaker 1']])),
      disposeSession: vi.fn(() => true)
    }
    const saved = vi.fn(async (_settings: unknown, _file: string, _lines: { name?: string }[]) => ({ ok: true }))
    const levels = [0.1, 0.2, 0.3, 0.4, 0.5]
    const pcm = new Float32Array(levels.length * 16_000)
    levels.forEach((level, i) => pcm.fill(level, i * 16_000, (i + 1) * 16_000))
    await refineLiveSavedSpeakersWithPyAnnote(
      {
        speakerIdProcessingEnabled: () => true,
        getSettings: () => ({}),
        safeMeetingBasename: (file: string) => file,
        getSpeakerId: () => speakerId,
        recallRead: async () => ({
          ok: true,
          lines: levels.map((_, i) => ({ speaker: 'them', text: `line ${i}`, t: (i + 1) * 20_000 }))
        }),
        getActiveMeetingContext: () => ({}),
        requireAuth: during.signedIn ?? (() => true),
        authStatus: () => ({}),
        updateMeetingTranscript: saved,
        auditLog: () => undefined,
        enqueueIngest: async () => undefined,
        resolveMeetingsFolder: () => '/meetings',
        releaseSpeakerEmbedding: async () => undefined,
        lowResourceProfile: computeLowResourceProfile(cores, ramGB, 'win32')
      } as unknown as SpeakerPostStopDeps,
      'northwind.md',
      {
        pcm,
        timeline: levels.map((_, i) => ({
          startSec: i,
          endSec: i + 1,
          capturedAtMs: (i + 1) * 20_000,
          durationMs: 1_000
        }))
      }
    )
    return { speakerId, saved }
  }

  it('without the pass over the whole recording, each kept passage gets its voice by itself', async () => {
    const { speakerId, saved } = await withoutWholePass(2, 4)
    expect(speakerId.labelSessionWindow.mock.calls.map(([, samples]) => samples.length)).toEqual([
      16_000, 16_000, 16_000, 16_000, 16_000
    ])
    // One voice that was counted twice is one voice. The user's own voice from the loudspeaker and the group of
    // voices beyond the limit are nobody's.
    expect(saved.mock.calls[0]?.[2].map((line) => line.name)).toEqual([
      'Speaker 1',
      'Speaker 2',
      'Speaker 1',
      undefined,
      undefined
    ])
    expect(speakerId.disposeSession).toHaveBeenCalledTimes(1)
  })

  it('waits when the next meeting starts between two passages', async () => {
    let listening = false
    let passages = 0
    const polls: Array<() => void> = []
    configureMeetingQuiet({
      listening: () => listening,
      strong: false,
      schedule: (run) => {
        polls.push(run)
      }
    })
    const done = withoutWholePass(2, 4, {
      read: () => {
        passages++
        listening = passages === 2
      }
    })
    await new Promise((resolve) => setImmediate(resolve))
    expect(passages).toBe(2)
    listening = false
    for (const run of polls.splice(0)) run()
    const { saved } = await done
    expect(passages).toBe(5)
    expect(saved).toHaveBeenCalledTimes(1)
  })

  it('ends when the person signs out between two passages', async () => {
    let signedIn = true
    const { speakerId, saved } = await withoutWholePass(2, 4, {
      read: () => {
        signedIn = false
      },
      signedIn: () => signedIn
    })
    expect(speakerId.labelSessionWindow).toHaveBeenCalledTimes(1)
    expect(saved).not.toHaveBeenCalled()
    expect(speakerId.disposeSession).toHaveBeenCalledTimes(1)
  })

  it('a stronger PC told the voices apart during the meeting and does not do it again', async () => {
    const { speakerId, saved } = await withoutWholePass(8, 16)
    expect(speakerId.createSession).not.toHaveBeenCalled()
    expect(saved).not.toHaveBeenCalled()
  })

  const afterAWait = async (signedIn: () => boolean, folder: () => string) => {
    let listening = true
    const polls: Array<() => void> = []
    configureMeetingQuiet({
      listening: () => listening,
      strong: false,
      schedule: (run) => {
        polls.push(run)
      }
    })
    const updateMeetingTranscript = vi.fn(async (_settings: unknown) => ({ ok: true }))
    const diarizeAudio = vi.fn(async () => ({
      segments: [{ speaker: 'Speaker 1', startSec: 0, endSec: 1 }],
      speakerCount: 1
    }))
    const done = refineLiveSavedSpeakersWithPyAnnote(
      {
        speakerIdProcessingEnabled: () => true,
        getSettings: () => ({ meetingsFolder: folder() }),
        safeMeetingBasename: (file: string) => file,
        getSpeakerId: () => ({ diarizeAudio }),
        recallRead: async () => ({ ok: true, lines: [{ speaker: 'them', text: 'hello', t: 1_000 }] }),
        getActiveMeetingContext: () => ({}),
        requireAuth: signedIn,
        authStatus: () => ({}),
        updateMeetingTranscript,
        auditLog: () => undefined,
        enqueueIngest: async () => undefined,
        resolveMeetingsFolder: () => folder(),
        releaseSpeakerEmbedding: async () => undefined,
        lowResourceProfile: computeLowResourceProfile(2, 4, 'win32')
      } as unknown as SpeakerPostStopDeps,
      'northwind.md',
      {
        pcm: new Float32Array(16_000),
        timeline: [{ startSec: 0, endSec: 1, capturedAtMs: 1_000, durationMs: 1_000 }]
      }
    )
    await new Promise((resolve) => setImmediate(resolve))
    return {
      finish: async () => {
        listening = false
        for (const run of polls.splice(0)) run()
        await done
      },
      diarizeAudio,
      updateMeetingTranscript
    }
  }

  it('a sign-out during the wait leaves the saved meeting alone', async () => {
    let signedIn = true
    const pass = await afterAWait(
      () => signedIn,
      () => 'northwind'
    )
    signedIn = false
    await pass.finish()
    expect(pass.diarizeAudio).not.toHaveBeenCalled()
    expect(pass.updateMeetingTranscript).not.toHaveBeenCalled()
  })

  it('names are written with the settings in force after the wait', async () => {
    let folder = 'before'
    const pass = await afterAWait(
      () => true,
      () => folder
    )
    folder = 'after'
    await pass.finish()
    expect(pass.updateMeetingTranscript.mock.calls[0]?.[0]).toEqual({ meetingsFolder: 'after' })
  })
})

describe('lowest tier: names seen on screen during the meeting are bound after Stop', () => {
  afterEach(() => resetScreenSpeakers())

  /** Three score frames, which is what the on-screen speaking ring needs before it counts. */
  const ringSeen = (name: string, atMs: number): void => {
    for (const before of [2_000, 1_000, 500, 0])
      noteScreenScores({
        platform: 'win32',
        title: 'Weekly | Microsoft Teams',
        permission: 'granted',
        screenContextOn: true,
        excluded: false,
        privateWindow: false,
        scores: [{ name, score: 1 }],
        at: atMs - before
      })
  }

  /** No calendar invite, the normal case. Two windows of one remote voice. */
  const namesAfter = async (seenAt: number[]): Promise<Array<string | undefined>> => {
    const spool = createLiveSpeakerSpool({ maxMinutes: 1 })
    for (const at of [10_000, 20_000]) spool.append('live:1', new Float32Array(48_000), at)
    for (const at of seenAt) ringSeen('Sarah Chen', at)
    const spooled = spool.takeForDiarization('live:1')!
    resetScreenSpeakers() // what closing the meeting's session does, before the pass runs
    let saved: Array<{ name?: string }> = []
    await refineLiveSavedSpeakersWithPyAnnote(
      {
        speakerIdProcessingEnabled: () => true,
        getSettings: () => ({}),
        safeMeetingBasename: (file: string) => file,
        getSpeakerId: () => ({
          diarizeAudio: async () => ({ segments: [{ speaker: 'Speaker 1', startSec: 0, endSec: 20 }], speakerCount: 1 })
        }),
        recallRead: async () => ({
          ok: true,
          lines: [10_000, 20_000].map((t) => ({ speaker: 'them', text: 'the renewal is due in May', t }))
        }),
        getActiveMeetingContext: () => ({}),
        requireAuth: () => true,
        authStatus: () => ({}),
        updateMeetingTranscript: async (_settings: unknown, _file: string, lines: Array<{ name?: string }>) => {
          saved = lines
          return { ok: true }
        },
        auditLog: () => undefined,
        enqueueIngest: async () => undefined,
        resolveMeetingsFolder: () => 'northwind',
        releaseSpeakerEmbedding: async () => undefined,
        lowResourceProfile: computeLowResourceProfile(2, 4, 'win32')
      } as unknown as SpeakerPostStopDeps,
      'northwind.md',
      spooled
    )
    return saved.map((line) => line.name)
  }

  it('the voice whose two windows showed a name gets that name', async () => {
    expect(await namesAfter([10_000, 20_000])).toEqual(['Sarah Chen', 'Sarah Chen'])
  })

  it('one window is not enough evidence: the voice stays numbered', async () => {
    expect(await namesAfter([10_000])).toEqual(['Speaker 1', 'Speaker 1'])
  })
})
