import { afterEach, describe, expect, it, vi } from 'vitest'

const ensure = vi.hoisted(() => vi.fn(async () => true))
const restScreenReader = vi.hoisted(() => vi.fn())
const voices = vi.hoisted(() => ({ delegate: {}, register: vi.fn() }))
vi.mock('electron')
vi.mock('../infra/process/ocr-frame-parent', () => ({ ocrFrames: () => ({ rest: restScreenReader }) }))
vi.mock('../speaker-model-ensure', () => ({ ensureSpeakerEmbeddingModel: ensure }))
vi.mock('../features/speaker-attribution/meeting-attendees-context', () => ({
  refreshActiveMeetingAttendees: async () => undefined
}))
vi.mock('../parakeet', () => ({ parakeetSpeakerEmbeddingDelegate: voices.delegate }))
vi.mock('../speaker-embedding-client', () => ({ setLeanSpeakerEmbeddingDelegate: voices.register }))
vi.mock('../teams-meeting-notice', () => ({ stopTeamsObjectionWatch: () => undefined }))

import { configureMeetingQuiet, resetMeetingQuietForTests } from '../infra/scheduler/meeting-quiet'
import { setVoiceNamesAfterStopForTests } from '../speaker-after-stop'
import { createMeetingPhaseLifecycleCallbacks } from './overlay-window-lifecycle'

describe('speaker warm-up when a meeting starts', () => {
  afterEach(() => {
    setVoiceNamesAfterStopForTests(undefined)
    resetMeetingQuietForTests()
    ensure.mockClear()
    restScreenReader.mockClear()
  })

  const start = () => {
    let listening = true
    const polls: Array<() => void> = []
    configureMeetingQuiet({
      listening: () => listening,
      strong: false,
      schedule: (run) => {
        polls.push(run)
      }
    })
    const available = vi.fn(async () => true)
    createMeetingPhaseLifecycleCallbacks({
      noteMeetingListening: () => undefined,
      speakerIdProcessingEnabled: () => true,
      getSpeakerId: () => ({ available }),
      onTeamsMeetingStop: async () => undefined
    }).warmListenPath()
    const stop = async (): Promise<void> => {
      listening = false
      for (const run of polls.splice(0)) run()
      await new Promise((resolve) => setImmediate(resolve))
    }
    return { available, stop }
  }

  it('the lowest tier fetches and loads nothing until the meeting is over', async () => {
    setVoiceNamesAfterStopForTests(true)
    const { available, stop } = start()
    await new Promise((resolve) => setImmediate(resolve))
    expect(ensure).not.toHaveBeenCalled()
    await stop()
    expect(ensure).toHaveBeenCalledTimes(1)
    expect(available).not.toHaveBeenCalled()
  })

  it('an import can tell voices apart in the small installer before any meeting', () => {
    voices.register.mockClear()
    createMeetingPhaseLifecycleCallbacks({
      noteMeetingListening: () => undefined,
      speakerIdProcessingEnabled: () => true,
      getSpeakerId: () => ({ available: async () => true }),
      onTeamsMeetingStop: async () => undefined
    })
    expect(voices.register).toHaveBeenCalledExactlyOnceWith(voices.delegate)
  })

  it.each([true, false])('releases the resting screen reader at the start only on the lowest tier (%s)', (lowest) => {
    setVoiceNamesAfterStopForTests(lowest)
    start()
    expect(restScreenReader).toHaveBeenCalledTimes(lowest ? 1 : 0)
  })

  it('other PCs warm the voice model at the start', async () => {
    setVoiceNamesAfterStopForTests(false)
    const { available } = start()
    await vi.waitFor(() => expect(available).toHaveBeenCalledWith('live'))
  })
})
