/**
 * The Other providers tile grid is gone. Featured providers are chosen from a saved key.
 * Cloudflare stays its own section so login does not depend on that grid.
 */
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, PublicSettingsSchema, type PublicSettings } from '@shared/ipc'
import { mountComponent, textOf, type El, type Props } from '../../test-helpers/hook-runtime'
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

const openPage = () =>
  mountComponent(AiSection, {
    settings: settings(),
    patch: async () => settings(),
    saveKey: async () => {},
    recoverEncryptedProfile: async () => ({ ok: true }),
    clearKey: async () => {},
    testKey: async () => ({ ok: true })
  })

describe('AiSection without Other providers or Model provider grid', () => {
  it('removes Experience: more models, Model provider, Other providers, and standalone Anthropic card', () => {
    const m = openPage()
    const found = titles(m.all())
    const text = textOf(m.tree())
    expect(found).not.toContain('Other providers')
    expect(found).not.toContain('Experience: more models')
    expect(found).not.toContain('Model provider')
    expect(text).not.toContain('Other providers')
    expect(text).not.toContain('Experience: more models')
    expect(text).not.toContain('Model provider')
    expect(text).not.toContain('Use this')
    expect(m.all().some((el) => (el.type as { name?: string }).name === 'ApiKeyOne')).toBe(true)
    expect(m.all().some((el) => (el.type as { name?: string }).name === 'ResilienceSection')).toBe(true)
    expect(m.all().some((el) => el.type && (el.type as { name?: string }).name === 'AccountSection')).toBe(true)
    expect(m.all().some((el) => el.type && (el.type as { name?: string }).name === 'DustSignInCard')).toBe(true)
  })

  it('Backups & limits holds only a switch that changes something', () => {
    const card = openPage()
      .all()
      .find((el) => (el.type as { name?: string }).name === 'ResilienceSection')
    if (!card) throw new Error('Backups & limits is missing')
    const labels = mountComponent(card.type as (props: Props) => unknown, card.props)
      .all()
      .map((el) => el.props.label)
      .filter((label) => typeof label === 'string')
    expect(labels).toEqual(['Switch before hitting a limit'])
  })
})
