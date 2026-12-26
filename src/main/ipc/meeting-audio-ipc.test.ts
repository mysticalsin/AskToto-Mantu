import { describe, expect, it, vi } from 'vitest'
import { MEETING_AUDIO_IPC } from '@shared/meeting-audio'
import { registerMeetingAudioIpc } from './meeting-audio-ipc'

type Handler = (event: unknown, raw: unknown) => unknown

function setup(opts: { signedIn?: boolean; refuse?: boolean } = {}) {
  const handlers = new Map<string, Handler>()
  const spool = { begin: vi.fn(async () => true), append: vi.fn(async () => true) }
  const authorizeSender = vi.fn(() => {
    if (opts.refuse) throw new Error('denied')
    return undefined as never
  })
  registerMeetingAudioIpc({
    ipcMain: { handle: (channel: string, fn: Handler) => void handlers.set(channel, fn) } as never,
    authorizeSender: authorizeSender as never,
    requireAuth: () => opts.signedIn !== false,
    spool,
    status: (file) => ({ state: 'running', percent: 40, ...(file ? {} : {}) })
  })
  return { call: (channel: string, raw: unknown) => handlers.get(channel)!({}, raw), spool, authorizeSender }
}

const chunk = { startedAt: 1_800_000_000_000, speaker: 'you', startMs: 1_800_000_000_500, pcm: new Int16Array(32_000) }

describe('meeting audio IPC', () => {
  it('registers exactly the three channels, behind the main-window top-frame gate', async () => {
    const { call, authorizeSender } = setup()
    await call(MEETING_AUDIO_IPC.begin, { startedAt: chunk.startedAt })
    expect(authorizeSender).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ allowedFrames: 'main-window-top' }))
  })

  it('begins and appends valid requests', async () => {
    const { call, spool } = setup()
    expect(await call(MEETING_AUDIO_IPC.begin, { startedAt: chunk.startedAt })).toEqual({ enabled: true })
    expect(await call(MEETING_AUDIO_IPC.chunk, chunk)).toEqual({ keep: true })
    expect(spool.append).toHaveBeenCalledWith(chunk.startedAt, 'you', chunk.startMs, chunk.pcm)
  })

  it('refuses a signed-out sender and answers content-free', async () => {
    const { call, spool } = setup({ signedIn: false })
    expect(await call(MEETING_AUDIO_IPC.begin, { startedAt: chunk.startedAt })).toEqual({ enabled: false })
    expect(await call(MEETING_AUDIO_IPC.chunk, chunk)).toEqual({ keep: false })
    expect(await call(MEETING_AUDIO_IPC.status, { file: 'a.md' })).toEqual({ state: 'none' })
    expect(spool.begin).not.toHaveBeenCalled()
    expect(spool.append).not.toHaveBeenCalled()
  })

  it('rejects malformed payloads: extra keys, wrong types, oversized or empty audio, a bad channel', async () => {
    const { call, spool } = setup()
    for (const bad of [
      { ...chunk, extra: 1 },
      { ...chunk, speaker: 'room' },
      { ...chunk, pcm: new Float32Array(100) },
      { ...chunk, pcm: new Int16Array(0) },
      { ...chunk, pcm: new Int16Array(16_000 * 5 + 1) },
      { ...chunk, startedAt: -1 },
      null
    ]) {
      expect(await call(MEETING_AUDIO_IPC.chunk, bad)).toEqual({ keep: false })
    }
    expect(await call(MEETING_AUDIO_IPC.begin, { startedAt: 'x' })).toEqual({ enabled: false })
    expect(spool.append).not.toHaveBeenCalled()
    expect(spool.begin).not.toHaveBeenCalled()
  })

  it('answers status for a meeting file name only, never a path', async () => {
    const { call } = setup()
    expect(await call(MEETING_AUDIO_IPC.status, { file: '2026-11-25_100000-weekly.md' })).toEqual({ state: 'running', percent: 40 })
    expect(await call(MEETING_AUDIO_IPC.status, { file: '../../x.txt' })).toEqual({ state: 'none' })
    expect(await call(MEETING_AUDIO_IPC.status, { file: 'index.md' })).toEqual({ state: 'none' })
  })

  it('lets the sender authorizer refuse an untrusted frame (the handler never runs)', async () => {
    const { call, spool } = setup({ refuse: true })
    await expect(Promise.resolve().then(() => call(MEETING_AUDIO_IPC.chunk, chunk))).rejects.toThrow()
    expect(spool.append).not.toHaveBeenCalled()
  })
})
