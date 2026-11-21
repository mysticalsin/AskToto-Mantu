/**
 * Sweep B red tests. t864u routing: Haiku or Sonnet via the CLI, then the API key,
 * then the company provider. Never an Opus id. 401, 429 and 500 leave the CLI.
 */
import { describe, expect, it, vi } from 'vitest'
import { holdTierClass } from './providers'
import {
  API_HAIKU,
  cliFailureKind,
  interactiveSurfaceModel,
  type InteractiveRouteInput
} from './interactive-surface-model'

vi.mock('electron')

const company = { regular: 'synthetic-flash', heavier: 'synthetic-pro' }

function seat(over: Partial<InteractiveRouteInput> = {}): InteractiveRouteInput {
  return {
    mode: 'answer',
    prompt: 'synthetic question about a synthetic meeting',
    cliConnected: false,
    hasAnthropicKey: true,
    companyProvider: 'cloudflare',
    companyModels: company,
    ...over
  }
}

describe('interactive surface order and Opus refusal', () => {
  it('uses the API key before the company provider when the CLI is down', () => {
    const route = interactiveSurfaceModel(seat())
    expect(route.ok).toBe(true)
    if (!route.ok) return
    expect(route.provider).toBe('anthropic')
    expect(route.model).toBe(API_HAIKU)
    expect(route.model.toLowerCase()).not.toContain('opus')
  })

  it('leaves the CLI on provider 401, 429 and 500', async () => {
    const { retrySurfaceAfterCli } = await import('../main/ask-route')
    const input = seat({ cliConnected: true })
    for (const message of ['401 Unauthorized', '429 Too Many Requests', '500 Internal Server Error']) {
      expect(cliFailureKind(message)).not.toBeNull()
      const next = retrySurfaceAfterCli(input, message)
      expect(next).not.toBeNull()
      expect(next?.provider).not.toBe('claude-cli')
      expect(next?.provider).toBe('anthropic')
      expect(next?.model).toBe(API_HAIKU)
    }
  })

  it('does not select an Opus id for Dust', () => {
    expect(holdTierClass('dust', 'base', 'agent_a', 'claude-opus-4-8')).not.toMatch(/opus/i)
    expect(holdTierClass('dust', 'think', 'claude-opus-4-8', 'claude-opus-4-8')).not.toMatch(/opus/i)
    expect(holdTierClass('dust', 'base', 'purpose', 'purpose')).toBe('purpose')
  })
})
