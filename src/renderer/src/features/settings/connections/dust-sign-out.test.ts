import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, PublicSettingsSchema, type PublicSettings } from '@shared/ipc'
import { signOutDust } from './dust-sign-out'

function settings(overrides: Partial<PublicSettings> = {}): PublicSettings {
  return PublicSettingsSchema.parse({
    ...DEFAULT_SETTINGS,
    hasApiKey: false,
    providerReady: false,
    visionReady: false,
    hasKeys: { dust: true },
    hasEncryption: true,
    resolvedMeetingsFolder: '',
    dustWorkspaceId: 'ws-north',
    provider: 'dust',
    providerModels: { dust: 'agent-north' },
    ...overrides
  })
}

describe('signOutDust', () => {
  it('does nothing when the person cancels', async () => {
    const patch = vi.fn()
    const clearKey = vi.fn()
    const result = await signOutDust({
      settings: settings(),
      patch,
      clearKey,
      confirm: async () => false
    })
    expect(result).toEqual({ ok: false, cancelled: true })
    expect(patch).not.toHaveBeenCalled()
    expect(clearKey).not.toHaveBeenCalled()
  })

  it('writes the disconnect settings before it removes the saved key', async () => {
    const order: string[] = []
    const patch = vi.fn(async () => {
      order.push('patch')
    })
    const clearKey = vi.fn(async () => {
      order.push('clear')
    })
    const result = await signOutDust({
      settings: settings(),
      patch,
      clearKey,
      confirm: async () => true
    })
    expect(result).toEqual({ ok: true })
    expect(order).toEqual(['patch', 'clear'])
    expect(clearKey).toHaveBeenCalledWith('dust')
    const body = patch.mock.calls[0]?.[0] as Partial<PublicSettings>
    expect(body.dustWorkspaceId).toBe('')
    expect(body.dustBaseUrl).toBe('https://dust.tt')
  })

  it('leaves the key in place when the settings write fails', async () => {
    const clearKey = vi.fn()
    const result = await signOutDust({
      settings: settings(),
      patch: async () => {
        throw new Error('disk full')
      },
      clearKey,
      confirm: async () => true
    })
    expect(result.ok).toBe(false)
    if (result.ok || result.cancelled) return
    expect(result.error).toMatch(/unchanged/i)
    expect(result.error).not.toContain('disk full')
    expect(clearKey).not.toHaveBeenCalled()
  })

  it('does not echo a confirmation failure and leaves the key in place', async () => {
    const token = 'dust-live-token-0123456789abcdef'
    const patch = vi.fn()
    const clearKey = vi.fn()
    const result = await signOutDust({
      settings: settings(),
      patch,
      clearKey,
      confirm: async () => {
        throw new Error(`sheet ${token}`)
      }
    })
    expect(result.ok).toBe(false)
    if (result.ok || result.cancelled) return
    expect(result.error).toMatch(/unchanged/i)
    expect(result.error).not.toContain(token)
    expect(patch).not.toHaveBeenCalled()
    expect(clearKey).not.toHaveBeenCalled()
  })

  it('says the key is still saved when removal fails, without echoing a credential', async () => {
    const token = 'dust-live-token-0123456789abcdef'
    const result = await signOutDust({
      settings: settings(),
      patch: async () => {},
      clearKey: async () => {
        throw new Error(`locked ${token}`)
      },
      confirm: async () => true
    })
    expect(result.ok).toBe(false)
    if (result.ok || result.cancelled) return
    expect(result.error).toMatch(/saved key/i)
    expect(result.error).not.toContain(token)
  })
})
