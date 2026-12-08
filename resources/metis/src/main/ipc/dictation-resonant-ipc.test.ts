import { describe, expect, it, vi } from 'vitest'
import { DICTATION_RESONANT_IPC, EMPTY_VOICE_INSIGHTS } from '@shared/dictation-resonant'
import type { AuthorizeSender } from './sender-auth'
import { registerDictationResonantIpc } from './dictation-resonant-ipc'

describe('registerDictationResonantIpc', () => {
  it('registers all 4 channels behind authorizeSender + requireAuth and handles valid + refused calls', async () => {
    const handlers = new Map<string, (event: unknown, raw?: unknown) => Promise<unknown>>()
    let signedIn = true
    const authorizeSender = vi.fn(() => null) as unknown as AuthorizeSender

    const clipRecovery = {
      listRecoverableClips: vi.fn(async () => [
        {
          id: 'clip-1',
          status: 'interrupted' as const,
          createdAtMs: 1_700_000_000_000,
          updatedAtMs: 1_700_000_001_000,
          language: 'en',
          engine: 'whisper',
          appName: 'Slack',
          sampleRate: 16_000,
          durationMs: 2_500,
          hasAudio: true
        }
      ]),
      retranscribeClip: vi.fn(async (id: string, opts: { engine?: string; language?: string }) => ({
        ok: true,
        clipId: id,
        text: 'Recovered text',
        engine: opts.engine ?? 'parakeet',
        language: opts.language ?? 'fr'
      }))
    }

    const voiceInsights = {
      getSummary: vi.fn(async () => ({
        ...EMPTY_VOICE_INSIGHTS,
        today: { words: 120, sessions: 2, avgWpm: 120, timeSavedSec: 120 }
      }))
    }

    registerDictationResonantIpc({
      ipcMain: { handle: (channel: string, fn: never) => void handlers.set(channel, fn) },
      authorizeSender,
      requireAuth: () => signedIn,
      clipRecovery,
      voiceInsights,
      transcribeClip: async () => 'Recovered text'
    })

    expect([...handlers.keys()].sort()).toEqual(Object.values(DICTATION_RESONANT_IPC).sort())

    // List recoverable clips
    const clips = await handlers.get(DICTATION_RESONANT_IPC.listRecoverableClips)!({})
    expect(clips).toEqual({ clips: [expect.objectContaining({ id: 'clip-1', status: 'interrupted' })] })

    // Re-transcribe latest clip with engine/language override
    const retried = await handlers.get(DICTATION_RESONANT_IPC.retranscribeLastClip)!({}, { engine: 'parakeet', language: 'fr' })
    expect(retried).toEqual({
      ok: true,
      clipId: 'clip-1',
      text: 'Recovered text',
      engine: 'parakeet',
      language: 'fr'
    })

    // Voice insights
    const insights = await handlers.get(DICTATION_RESONANT_IPC.getVoiceInsights)!({})
    expect((insights as { today: { words: number } }).today.words).toBe(120)

    // Selection transform (local fast-path)
    const transformed = await handlers.get(DICTATION_RESONANT_IPC.transformSelection)!(
      {},
      { selection: 'hello world', instruction: 'uppercase' }
    )
    expect(transformed).toEqual({ ok: true, text: 'HELLO WORLD', mode: 'local', action: 'uppercase' })

    // Signed out -> fail-closed safe fallbacks
    signedIn = false
    expect(await handlers.get(DICTATION_RESONANT_IPC.listRecoverableClips)!({})).toEqual({ clips: [] })
    expect(await handlers.get(DICTATION_RESONANT_IPC.getVoiceInsights)!({})).toEqual(EMPTY_VOICE_INSIGHTS)
    expect(await handlers.get(DICTATION_RESONANT_IPC.retranscribeLastClip)!({}, {})).toEqual({
      ok: false,
      clipId: '',
      reason: 'refused'
    })
  })
})
