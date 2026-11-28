import { describe, expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import { PROVIDER_KEY_IPC } from '@shared/provider-key-detect'
import { handleVerifyProviderKey, registerProviderKeyIpc } from './provider-key-ipc'

const KEY = 'sk-proj-FIXTUREKEYFIXTURE'
const event = { sender: {} } as IpcMainInvokeEvent

describe('provider key IPC', () => {
  it('checks the sender before it verifies, and refuses a signed-out caller', async () => {
    const verify = vi.fn(async () => ({
      ok: true as const,
      providerId: 'openai' as const,
      model: 'gpt-4o',
      message: 'Connected to GPT · OpenAI'
    }))
    const assertMainWindow = vi.fn()
    const denied = await handleVerifyProviderKey(KEY, {
      event,
      assertMainWindow,
      requireAuth: () => false,
      verify
    })
    expect(assertMainWindow).toHaveBeenCalledWith(event)
    expect(verify).not.toHaveBeenCalled()
    expect(JSON.stringify(denied)).not.toContain(KEY)

    assertMainWindow.mockImplementation(() => {
      throw new Error('sender')
    })
    await expect(
      handleVerifyProviderKey(KEY, { event, assertMainWindow, requireAuth: () => true, verify })
    ).rejects.toThrow('sender')
    expect(verify).not.toHaveBeenCalled()
  })

  it('returns the verified provider and never writes the key itself', async () => {
    const verify = vi.fn(async () => ({
      ok: true as const,
      providerId: 'openai' as const,
      model: 'gpt-4o',
      message: 'Connected to GPT · OpenAI'
    }))
    const ok = await handleVerifyProviderKey(
      { key: `  ${KEY}  ` },
      { event, assertMainWindow: () => undefined, requireAuth: () => true, verify }
    )
    expect(verify).toHaveBeenCalledWith(KEY)
    expect(ok).toEqual({
      ok: true,
      providerId: 'openai',
      model: 'gpt-4o',
      message: 'Connected to GPT · OpenAI'
    })
  })

  it('rejects a malformed payload without calling verify', async () => {
    const verify = vi.fn()
    for (const payload of [null, 12, { key: 4 }, { key: 'x'.repeat(600) }, { key: '' }]) {
      const result = await handleVerifyProviderKey(payload, {
        event,
        assertMainWindow: () => undefined,
        requireAuth: () => true,
        verify
      })
      expect(result.ok).toBe(false)
    }
    expect(verify).not.toHaveBeenCalled()
  })

  it('registers both channels behind the main-window check', async () => {
    const handlers = new Map<string, (event: IpcMainInvokeEvent, payload: unknown) => unknown>()
    const assertMainWindow = vi.fn()
    registerProviderKeyIpc({
      ipcMain: { handle: (channel, handler) => void handlers.set(channel, handler) },
      assertMainWindow,
      requireAuth: () => true,
      verify: vi.fn(async () => ({ ok: false as const, message: 'no' })),
      notice: () => 'That provider is no longer available. Métis is using Cloudflare.'
    })
    expect([...handlers.keys()].sort()).toEqual([PROVIDER_KEY_IPC.notice, PROVIDER_KEY_IPC.verify].sort())
    expect(await handlers.get(PROVIDER_KEY_IPC.notice)?.(event, undefined)).toMatch(/Cloudflare/)
    expect(assertMainWindow).toHaveBeenCalled()
  })
})
