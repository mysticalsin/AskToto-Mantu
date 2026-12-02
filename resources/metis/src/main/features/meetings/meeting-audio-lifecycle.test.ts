import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  bindMeetingAudioLifecycle,
  meetingAudioDeleted,
  meetingAudioDiscarded,
  meetingAudioSaved
} from './meeting-audio-lifecycle'

let unbind: (() => void) | undefined
afterEach(() => unbind?.())

describe('meeting audio lifecycle seam', () => {
  it('is a quiet no-op until something is bound', async () => {
    await expect(meetingAudioSaved(1, '/folder/a.md')).resolves.toBeUndefined()
    await expect(meetingAudioDiscarded(1)).resolves.toBeUndefined()
    await expect(meetingAudioDeleted('a.md')).resolves.toBeUndefined()
  })

  it('hands the bound implementation a basename, never a path', async () => {
    const saved = vi.fn(async () => undefined)
    unbind = bindMeetingAudioLifecycle({ saved, discarded: vi.fn(async () => undefined), deleted: vi.fn(async () => undefined) })
    await meetingAudioSaved(5, '/Users/someone/Meetings/2026-11-25_100000-weekly.md')
    await meetingAudioSaved(6, undefined)
    expect(saved).toHaveBeenCalledTimes(1)
    expect(saved).toHaveBeenCalledWith(5, '2026-11-25_100000-weekly.md')
  })

  it('never lets an audio failure reach a save, a discard or a delete', async () => {
    const boom = vi.fn(async () => {
      throw new Error('disk')
    })
    unbind = bindMeetingAudioLifecycle({ saved: boom, discarded: boom, deleted: boom })
    await expect(meetingAudioSaved(1, 'a.md')).resolves.toBeUndefined()
    await expect(meetingAudioDiscarded(1)).resolves.toBeUndefined()
    await expect(meetingAudioDeleted('a.md')).resolves.toBeUndefined()
  })
})
