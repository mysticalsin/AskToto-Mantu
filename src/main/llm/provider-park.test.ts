import { beforeEach, describe, expect, it, vi } from 'vitest'

const store = vi.hoisted(() => ({
  settings: { cliConnected: {} as Record<string, boolean>, lastClickedCli: undefined as string | undefined }
}))
vi.mock('../store', () => ({
  getSettings: () => store.settings,
  setSettings: (patch: Record<string, unknown>) => {
    store.settings = { ...store.settings, ...patch } as typeof store.settings
    return store.settings
  }
}))

import { failoverLine, limitReason } from '@shared/failover-line'
import { resetModelMemory, withModelFallback } from '@shared/model-ladder'
import { classifyExhaustion } from './exhaustion'
import { markCliConnected, parkCliLimit, withParkReason } from './provider-park'
import { isCoolingDown, recordExhausted, recordRateLimited, resetAllProviderHealth } from './provider-health'

const HOUR = 60 * 60 * 1000

beforeEach(() => {
  resetAllProviderHealth()
  store.settings = { cliConnected: {}, lastClickedCli: undefined }
})

const hop = (from: string, reason = 'failover') => ({ from, to: 'claude-cli', at: 1, reason })

describe('withParkReason', () => {
  it('annotates a hop whose from provider is parked on a usage cap', () => {
    const resetAt = Date.now() + 5 * HOUR
    recordExhausted('codex-cli', 'usage-cap', { resetAt })
    expect(withParkReason(hop('codex-cli'))?.reason).toBe(limitReason(resetAt))
  })

  it('leaves the hop alone when from is not parked', () => {
    const h = hop('codex-cli')
    expect(withParkReason(h)).toEqual(h)
  })

  it('leaves the hop alone when from is only rate limited', () => {
    recordRateLimited('codex-cli', 60_000)
    const h = hop('codex-cli')
    expect(withParkReason(h)).toEqual(h)
  })

  it('leaves the hop alone when a different provider is parked', () => {
    recordExhausted('claude-cli', 'usage-cap', { resetAt: Date.now() + HOUR })
    const h = hop('codex-cli')
    expect(withParkReason(h)).toEqual(h)
  })

  it('passes null through', () => {
    expect(withParkReason(null)).toBeNull()
  })
})

describe('markCliConnected', () => {
  it('connects the CLI, remembers the click and clears its park', () => {
    recordExhausted('codex-cli', 'usage-cap', { resetAt: Date.now() + 5 * HOUR })
    expect(isCoolingDown('codex-cli')).toBe(true)
    markCliConnected('codex-cli')
    expect(isCoolingDown('codex-cli')).toBe(false)
    expect(store.settings.cliConnected['codex-cli']).toBe(true)
    expect(store.settings.lastClickedCli).toBe('codex-cli')
  })
})

describe('Codex usage limit end to end', () => {
  it('one failure parks the CLI until the stated reset', () => {
    const now = new Date(2026, 10, 15, 9, 0).getTime()
    const text =
      'Codex · OpenAI CLI: You’ve hit your usage limit. Upgrade to Pro, or try again at Nov 20th, 2026 5:33 PM.'
    const sig = classifyExhaustion(text, null, now)
    expect(sig?.kind).toBe('usage-cap')
    recordExhausted('codex-cli', 'usage-cap', { resetAt: sig?.resetAt, retryAfterMs: sig?.retryAfterMs }, now)
    const resetAt = new Date(2026, 10, 20, 17, 33).getTime()
    expect(isCoolingDown('codex-cli', now + HOUR)).toBe(true)
    expect(isCoolingDown('codex-cli', resetAt - 1)).toBe(true)
    expect(isCoolingDown('codex-cli', resetAt + 1)).toBe(false)
  })

  it('a reset 29 days away parks for the 8 day maximum', () => {
    const now = new Date(2026, 10, 15, 9, 0).getTime()
    recordExhausted('codex-cli', 'usage-cap', { resetAt: now + 29 * 24 * HOUR }, now)
    expect(isCoolingDown('codex-cli', now + 7 * 24 * HOUR)).toBe(true)
    expect(isCoolingDown('codex-cli', now + 9 * 24 * HOUR)).toBe(false)
  })

  it('an unparsed usage limit parks for one hour', () => {
    const now = new Date(2026, 10, 15, 9, 0).getTime()
    const sig = classifyExhaustion('You’ve hit your usage limit.', null, now)
    expect(sig?.kind).toBe('usage-cap')
    recordExhausted('codex-cli', 'usage-cap', { resetAt: sig?.resetAt, retryAfterMs: sig?.retryAfterMs }, now)
    expect(isCoolingDown('codex-cli', now + HOUR - 1000)).toBe(true)
    expect(isCoolingDown('codex-cli', now + HOUR + 1000)).toBe(false)
  })
})

describe('a signed-in but capped CLI is parked, not cleared (one source of truth)', () => {
  it('markCliConnected with a weekly-limit session records the limit instead of clearing it', () => {
    markCliConnected('claude-cli', 'weekly-limit', 'Claude Code is signed in. Weekly usage limit reached.')
    expect(isCoolingDown('claude-cli')).toBe(true)
    expect(store.settings.cliConnected['claude-cli']).toBe(true)
  })

  it('parkCliLimit honours a stated reset', () => {
    const now = new Date(2026, 10, 15, 9, 0).getTime()
    const resetAt = now + 30 * HOUR
    parkCliLimit('claude-cli', 'weekly-limit', `Claude AI usage limit reached|${Math.floor(resetAt / 1000)}`, now)
    expect(isCoolingDown('claude-cli', now + 29 * HOUR)).toBe(true)
    expect(isCoolingDown('claude-cli', resetAt + 1000)).toBe(false)
  })

  it('a live verdict parks nothing', () => {
    parkCliLimit('claude-cli', 'live', 'ok')
    expect(isCoolingDown('claude-cli')).toBe(false)
  })
})

describe('a model the provider refused', () => {
  it('is told once, in the one-shot line under the bar', async () => {
    resetModelMemory()
    const ask = async (): Promise<void> => {
      let calls = 0
      withModelFallback(
        { providerId: 'openai', model: 'gpt-4o', handlers: { onDelta: (_: string) => {}, onError: (_: string) => {} } },
        (o) => {
          if (o.model === 'gpt-4o' && calls++ === 0) o.handlers.onError('404 The model does not exist')
          else o.handlers.onDelta('ok')
          return { abort: () => {} }
        }
      )
      await new Promise((r) => setTimeout(r, 0))
    }
    await ask()
    const told = withParkReason(null)
    expect(told).toMatchObject({ from: 'gpt-4o', to: 'gpt-6.1-terra' })
    expect(failoverLine(told!.from, told!.to, told!.reason)).toBe(
      'GPT · OpenAI did not accept gpt-4o, so gpt-6.1-terra answered.'
    )
    await ask()
    expect(withParkReason(null)?.at).toBe(told!.at)
    expect(withParkReason({ from: 'openai', to: 'groq', at: told!.at + 1, reason: 'failover' })?.to).toBe('groq')
    resetModelMemory()
    expect(withParkReason(null)).toBeNull()
  })
})
