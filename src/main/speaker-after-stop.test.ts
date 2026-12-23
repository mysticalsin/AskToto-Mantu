import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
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
})

describe('lowest tier: what main and the screens do', () => {
  const src = (file: string): string => readFileSync(join(__dirname, file), 'utf8')
  it('main keeps the audio and loads no voice model while the meeting listens', () => {
    expect(src('index.ts')).toContain('voiceNamesAfterStop()')
    expect(src('lifecycle/overlay-window-lifecycle.ts')).toContain('voiceNamesAfterStop()')
    expect(src('ipc/whisper-tier-ipc.ts')).toContain('voiceNamesAfterStop()')
    expect(src('live-speaker-spool.ts')).toContain('AFTER_STOP_SPOOL_MINUTES')
  })
  it('each place that shows speakers carries the one line', () => {
    for (const file of ['review/ReviewTranscript.tsx', 'right-edge/RightEdgeReader.tsx', 'Copilot.tsx'])
      expect(src(`../renderer/src/components/${file}`)).toContain('<VoiceNamesLaterLine')
    const line = src('../renderer/src/components/VoiceNamesLaterLine.tsx')
    expect(line).toContain("=== 'ultra-low-end'")
  })
})
