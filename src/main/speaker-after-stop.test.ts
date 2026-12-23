import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '@shared/ipc'
import { computeLowResourceProfile } from '@shared/device-budget'

vi.mock('electron')
vi.mock('./logger', () => ({ auditLog: vi.fn(), mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { registerAsrFeedIpc } from './ipc/asr-feed-ipc'
import { configureMeetingQuiet, resetMeetingQuietForTests } from './infra/scheduler/meeting-quiet'
import { setVoiceNamesAfterStopForTests } from './speaker-after-stop'
import { refineLiveSavedSpeakersWithPyAnnote, type SpeakerPostStopDeps } from './speaker-post-stop-refine'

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
