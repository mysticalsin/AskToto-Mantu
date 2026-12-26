import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, PublicSettingsSchema, type PublicSettings } from '@shared/ipc'
import { dustConnectionFacts, dustConnectionStatus } from './dust-connection-status'

function settings(overrides: Partial<PublicSettings> = {}): PublicSettings {
  return PublicSettingsSchema.parse({
    ...DEFAULT_SETTINGS,
    hasApiKey: false,
    providerReady: false,
    visionReady: false,
    hasKeys: {},
    hasEncryption: true,
    resolvedMeetingsFolder: '',
    ...overrides
  })
}

describe('dustConnectionStatus', () => {
  it('is off until both a saved key and a workspace are present', () => {
    expect(
      dustConnectionStatus({ hasKey: false, workspaceId: 'ws-north', agentId: 'agent-north', allowed: true })
    ).toEqual({ kind: 'off' })
    expect(dustConnectionStatus({ hasKey: true, workspaceId: '   ', agentId: 'agent-north', allowed: true })).toEqual({
      kind: 'off'
    })
  })

  it('asks for an agent when the key and workspace are saved but the agent id is blank', () => {
    expect(dustConnectionStatus({ hasKey: true, workspaceId: ' ws-north ', agentId: '  ', allowed: true })).toEqual({
      kind: 'needs-agent'
    })
  })

  it('is connected with the trimmed workspace and agent', () => {
    expect(
      dustConnectionStatus({ hasKey: true, workspaceId: ' ws-north ', agentId: ' agent-north ', allowed: true })
    ).toEqual({ kind: 'connected', workspaceId: 'ws-north', agentId: 'agent-north' })
  })

  it('blocks sign-in when the organisation does not allow Dust, even if a key is saved', () => {
    const status = dustConnectionStatus({
      hasKey: true,
      workspaceId: 'ws-north',
      agentId: 'agent-north',
      allowed: false
    })
    expect(status.kind).toBe('blocked')
    if (status.kind !== 'blocked') return
    expect(status.message).toMatch(/allow Dust/i)
    expect(status.message).toMatch(/admin/i)
  })
})

describe('dustConnectionFacts', () => {
  it('reads the saved Dust key, workspace and agent, and treats a missing allow-list as allowed', () => {
    const facts = dustConnectionFacts(
      settings({
        hasKeys: { dust: true },
        dustWorkspaceId: 'ws-north',
        providerModels: { dust: 'agent-north' }
      })
    )
    expect(facts).toEqual({ hasKey: true, workspaceId: 'ws-north', agentId: 'agent-north', allowed: true })
  })

  it('is not allowed when the allow-list is empty or omits Dust', () => {
    expect(dustConnectionFacts(settings({ allowedProviders: [] })).allowed).toBe(false)
    expect(dustConnectionFacts(settings({ allowedProviders: ['anthropic'] })).allowed).toBe(false)
    expect(dustConnectionFacts(settings({ allowedProviders: ['dust'] })).allowed).toBe(true)
  })
})
