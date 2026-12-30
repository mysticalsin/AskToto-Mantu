import { describe, expect, it, vi } from 'vitest'
import { DICTATION_ASSIST_IPC, EMPTY_VOICE_INSIGHTS } from '@shared/dictation-assist'
import type { AuthorizeSender } from './sender-auth'
import { registerDictationAssistIpc } from './dictation-assist-ipc'

describe('registerDictationAssistIpc', () => {
  it('registers its two channels behind authorizeSender + requireAuth and handles valid + refused calls', async () => {
    const handlers = new Map<string, (event: unknown, raw?: unknown) => Promise<unknown>>()
    let signedIn = true
    const authorizeSender = vi.fn(() => null) as unknown as AuthorizeSender

    const voiceInsights = {
      getSummary: vi.fn(async () => ({
        ...EMPTY_VOICE_INSIGHTS,
        today: { words: 120, sessions: 2, avgWpm: 120, timeSavedSec: 120 }
      }))
    }

    registerDictationAssistIpc({
      ipcMain: { handle: (channel: string, fn: never) => void handlers.set(channel, fn) },
      authorizeSender,
      requireAuth: () => signedIn,
      voiceInsights
    })

    expect([...handlers.keys()].sort()).toEqual(Object.values(DICTATION_ASSIST_IPC).sort())

    // Voice insights
    const insights = await handlers.get(DICTATION_ASSIST_IPC.getVoiceInsights)!({})
    expect((insights as { today: { words: number } }).today.words).toBe(120)

    // Selection transform (local fast-path)
    const transformed = await handlers.get(DICTATION_ASSIST_IPC.transformSelection)!(
      {},
      { selection: 'hello world', instruction: 'uppercase' }
    )
    expect(transformed).toEqual({ ok: true, text: 'HELLO WORLD', mode: 'local', action: 'uppercase' })

    // Signed out -> fail-closed safe fallbacks
    signedIn = false
    expect(await handlers.get(DICTATION_ASSIST_IPC.getVoiceInsights)!({})).toEqual(EMPTY_VOICE_INSIGHTS)
  })
})
