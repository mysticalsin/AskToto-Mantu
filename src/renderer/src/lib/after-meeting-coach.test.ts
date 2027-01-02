/**
 * Tony: the after-meeting coach is on whenever a cloud coach is configured.
 * Cold-call mode is not the switch. Coach paths use the base-tier model, never Opus by default.
 */
import { describe, expect, it } from 'vitest'
import { CLI_PROVIDER_IDS } from '@shared/ask-routing'
import {
  PROVIDER_IDS,
  PROVIDERS,
  applyInteractiveGuardrail,
  resolveModelTier,
  type ProviderId
} from '@shared/providers'
import { afterMeetingCoachEnabled, coachPathModel, type CloudCoachSetup } from './after-meeting-coach'

/** Opus as its own model id. "purpose" contains the letters but is not Opus. */
const OPUS_MODEL = /(^|[^a-z0-9])opus([^a-z0-9]|$)/i

/** The coach model the shared provider config actually resolves at base tier. */
function configuredCoachModel(id: ProviderId, models: Partial<Record<string, string>>): string {
  const raw = resolveModelTier(id, models, {}, 'base', {})
  return applyInteractiveGuardrail(id, 'base', raw).trim()
}

/** Claude and the CLIs: a picked model wins there, so a picked Opus keeps the coach. */
const ANY_PICK_COUNTS: readonly string[] = ['anthropic', 'claude-cli', 'codex-cli', 'gemini-cli']

/** Spec: a cloud provider counts when its coach model exists and, outside Claude and the CLIs, is not Opus.
 *  Local never counts. */
function providerCounts(id: string, model: string): boolean {
  if (id === 'local') return false
  if (!model) return false
  return ANY_PICK_COUNTS.includes(id) || !OPUS_MODEL.test(model)
}

const MODEL_OVERRIDES = ['', 'claude-opus-4-8', 'opus', 'OPUS', 'purpose-mini', 'claude-haiku-4-5-20251001', '  opus  ']

const MODES = ['cold-call', 'meeting', 'sales', 'general', ''] as const

describe('afterMeetingCoachEnabled', () => {
  it('stays off when no cloud coach is configured, even in cold-call mode', () => {
    for (const mode of MODES) {
      expect(afterMeetingCoachEnabled({ provider: 'cloudflare', providerReady: false, mode })).toBe(false)
      expect(afterMeetingCoachEnabled({ provider: 'local', providerReady: true, mode })).toBe(false)
    }
    expect(afterMeetingCoachEnabled(null)).toBe(false)
    expect(afterMeetingCoachEnabled(undefined)).toBe(false)
  })

  it('is on for a ready non-Opus cloud provider in every mode', () => {
    for (const mode of MODES) {
      expect(afterMeetingCoachEnabled({ provider: 'openai', providerReady: true, mode })).toBe(true)
    }
  })

  it('keeps a saved Anthropic model, and the coach stays on for a person who picked Opus', () => {
    const providerModels = { anthropic: 'claude-opus-4-8' }
    expect(coachPathModel('anthropic', providerModels)).toBe('claude-opus-4-8')
    expect(
      afterMeetingCoachEnabled({ provider: 'anthropic', providerReady: true, providerModels, mode: 'meeting' })
    ).toBe(true)
  })

  it('does not treat an Opus-class coach model as a configured cloud coach', () => {
    expect(
      afterMeetingCoachEnabled({
        provider: 'openai',
        providerReady: true,
        providerModels: { openai: 'claude-opus-4-8' },
        mode: 'cold-call'
      })
    ).toBe(false)
    expect(
      afterMeetingCoachEnabled({
        provider: 'openai',
        providerReady: true,
        providerModels: { openai: '  OPUS  ' },
        mode: 'meeting'
      })
    ).toBe(false)
  })

  it('treats purpose-mini as a real model, not Opus', () => {
    expect(
      afterMeetingCoachEnabled({
        provider: 'openai',
        providerReady: true,
        providerModels: { openai: 'purpose-mini' }
      })
    ).toBe(true)
  })

  it('turns on for Dust alone when the agent id is not Opus-class', () => {
    const dust: CloudCoachSetup = {
      provider: 'local',
      providerReady: false,
      hasKeys: { dust: true },
      dustWorkspaceId: 'ws-synthetic',
      providerModels: { dust: 'agt_synthetic' },
      mode: 'sales'
    }
    expect(afterMeetingCoachEnabled(dust)).toBe(true)
    expect(afterMeetingCoachEnabled({ ...dust, providerModels: { dust: 'claude-opus-4-8' } })).toBe(false)
    expect(afterMeetingCoachEnabled({ ...dust, hasKeys: {} })).toBe(false)
    expect(afterMeetingCoachEnabled({ ...dust, dustWorkspaceId: '   ' })).toBe(false)
    expect(afterMeetingCoachEnabled({ ...dust, providerModels: { dust: '' } })).toBe(false)
  })

  it('treats a connected Claude CLI as a coach on its fast model, and keeps it when Opus was picked', () => {
    expect(coachPathModel('claude-cli')).toBe(PROVIDERS['claude-cli'].fastModel)
    const setup: CloudCoachSetup = {
      provider: 'local',
      providerReady: false,
      cliConnected: { 'claude-cli': true },
      mode: 'general'
    }
    expect(afterMeetingCoachEnabled(setup)).toBe(true)
    expect(coachPathModel('claude-cli', { 'claude-cli': 'opus' })).toBe('opus')
    expect(afterMeetingCoachEnabled({ ...setup, providerModels: { 'claude-cli': 'opus' } })).toBe(true)
    expect(afterMeetingCoachEnabled({ ...setup, cliConnected: { 'claude-cli': false } })).toBe(false)
  })

  it('counts a connected Codex on its base model, whatever model the user picked', () => {
    const base: CloudCoachSetup = { provider: 'local', providerReady: false, cliConnected: { 'codex-cli': true } }
    expect(coachPathModel('codex-cli')).not.toMatch(OPUS_MODEL)
    expect(afterMeetingCoachEnabled(base)).toBe(true)
    expect(afterMeetingCoachEnabled({ ...base, providerModels: { 'codex-cli': 'opus' }, mode: 'cold-call' })).toBe(true)
    expect(afterMeetingCoachEnabled({ ...base, cliConnected: { 'codex-cli': false } })).toBe(false)
  })

  it('honours an allowlist boundary, including an empty list and a local-only list', () => {
    expect(afterMeetingCoachEnabled({ provider: 'openai', providerReady: true, allowedProviders: ['anthropic'] })).toBe(
      false
    )
    expect(afterMeetingCoachEnabled({ provider: 'openai', providerReady: true, allowedProviders: ['openai'] })).toBe(
      true
    )
    expect(afterMeetingCoachEnabled({ provider: 'openai', providerReady: true, allowedProviders: [] })).toBe(false)
    expect(
      afterMeetingCoachEnabled({
        provider: 'local',
        providerReady: false,
        cliConnected: { 'claude-cli': true },
        allowedProviders: ['local']
      })
    ).toBe(false)
    expect(afterMeetingCoachEnabled({ provider: 'not-a-provider', providerReady: true })).toBe(false)
    expect(afterMeetingCoachEnabled({ provider: '', providerReady: true })).toBe(false)
  })

  it('matches the provider spec for every provider and every model override, in both modes', () => {
    expect(CLI_PROVIDER_IDS).toEqual(['claude-cli', 'codex-cli', 'gemini-cli'])
    for (const id of PROVIDER_IDS) {
      for (const override of MODEL_OVERRIDES) {
        const providerModels = override ? { [id]: override } : {}
        const model = configuredCoachModel(id, providerModels)
        for (const mode of ['cold-call', 'meeting'] as const) {
          const enabled = afterMeetingCoachEnabled({
            provider: id,
            providerReady: true,
            providerModels,
            mode
          })
          expect(enabled, `${id} / ${JSON.stringify(override)} / ${mode}`).toBe(providerCounts(id, model))
        }
        expect(coachPathModel(id, providerModels), id).toBe(model)
        // Opus is only ever the person's own pick.
        if (OPUS_MODEL.test(model)) expect(model).toBe(override.trim())
      }
    }
  })
})
