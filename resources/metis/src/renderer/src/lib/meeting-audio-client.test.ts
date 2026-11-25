import { describe, expect, it, vi } from 'vitest'
import { createMeetingAudioClient, type MeetingAudioBridge } from './meeting-audio-client'

const pcm = new Int16Array(32_000)

describe('meeting audio client', () => {
  it('does nothing without a bridge and never throws', async () => {
    const client = createMeetingAudioClient(() => undefined)
    expect(await client.begin(1)).toBe(false)
    expect(() => client.push(1, 'you', pcm)).not.toThrow()
  })

  it('stamps each chunk with the wall-clock time of its first sample', async () => {
    const chunk = vi.fn(async () => true)
    const client = createMeetingAudioClient(() => ({ begin: async () => true, chunk }) as MeetingAudioBridge, () => 100_000)
    expect(await client.begin(7)).toBe(true)
    client.push(7, 'them', pcm)
    expect(chunk).toHaveBeenCalledWith({ startedAt: 7, speaker: 'them', startMs: 98_000, pcm })
  })

  it('stops sending for a meeting once main says to, and when it was never enabled', async () => {
    const chunk = vi.fn(async () => false)
    const client = createMeetingAudioClient(() => ({ begin: async () => true, chunk }) as MeetingAudioBridge)
    await client.begin(7)
    client.push(7, 'you', pcm)
    await Promise.resolve()
    await Promise.resolve()
    client.push(7, 'you', pcm)
    expect(chunk).toHaveBeenCalledTimes(1)
    const off = createMeetingAudioClient(() => ({ begin: async () => false, chunk }) as MeetingAudioBridge)
    expect(await off.begin(8)).toBe(false)
    off.push(8, 'you', pcm)
    expect(chunk).toHaveBeenCalledTimes(1)
  })

  it('treats a failing bridge as off', async () => {
    const client = createMeetingAudioClient(() => ({
      begin: async () => {
        throw new Error('ipc')
      },
      chunk: async () => true
    }))
    expect(await client.begin(1)).toBe(false)
  })
})
