/**
 * The Other providers tile grid is gone. Featured providers are chosen from a saved key.
 * Cloudflare stays its own section so login does not depend on that grid.
 */
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, PublicSettingsSchema, type PublicSettings } from '@shared/ipc'
import { mountComponent, textOf, type El } from '../../test-helpers/hook-runtime'
import { AiSection } from './AiSection'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

function settings(overrides: Partial<PublicSettings> = {}): PublicSettings {
  return PublicSettingsSchema.parse({
    ...DEFAULT_SETTINGS,
    hasApiKey: false,
    providerReady: false,
    visionReady: false,
    hasKeys: {},
    hasEncryption: true,
    masterKeyInKeychain: true,
    resolvedMeetingsFolder: '',
    ...overrides
  })
}

function titles(nodes: El[]): string[] {
  return nodes.map((el) => el.props.title).filter((title): title is string => typeof title === 'string')
}

describe('AiSection without Other providers', () => {
  it('does not render the Other providers section and keeps Cloudflare on its own', () => {
    const m = mountComponent(AiSection, {
      settings: settings(),
      patch: async () => settings(),
      saveKey: async () => {},
      recoverEncryptedProfile: async () => ({ ok: true }),
      clearKey: async () => {},
      testKey: async () => ({ ok: true })
    })
    const found = titles(m.all())
    expect(found).not.toContain('Other providers')
    expect(textOf(m.tree())).not.toContain('Other providers')
    expect(found).toContain('Cloudflare · AI Gateway')
    expect(m.all().some((el) => (el.type as { name?: string }).name === 'ResilienceSection')).toBe(true)
    expect(m.all().some((el) => el.type && (el.type as { name?: string }).name === 'AccountSection')).toBe(true)
    expect(m.all().some((el) => el.type && (el.type as { name?: string }).name === 'DustSignInCard')).toBe(true)
  })
})
