/**
 * Coach and top bar share one model preference.
 * Off: Claude Haiku. On: Claude Sonnet. Opus is never reachable. No escalation.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, PublicSettingsSchema } from './ipc'
import { PROVIDERS } from './providers'

const HAIKU = 'claude-haiku-4-5'
const SONNET = 'claude-sonnet-4-6'

async function policy(extraHardThinking: boolean) {
  const mod = await import('./interactive-surface-model')
  return mod.interactiveSurfaceModel({
    extraHardThinking,
    cliConnected: true,
    companyProvider: 'cloudflare',
    companyModels: {
      regular: '@cf/deepseek-ai/deepseek-v4-flash-0731',
      heavier: '@cf/deepseek-ai/deepseek-v4-pro-0813'
    }
  })
}

describe('interactive surface model', () => {
  it('defaults both surfaces to Haiku', async () => {
    const coach = await policy(false)
    const bar = await policy(false)
    expect(coach).toMatchObject({ ok: true, model: HAIKU, route: 'cli' })
    expect(bar).toMatchObject({ ok: true, model: HAIKU, route: 'cli' })
  })

  it('Extra hard thinking routes both surfaces to Sonnet', async () => {
    const coach = await policy(true)
    const bar = await policy(true)
    expect(coach).toMatchObject({ ok: true, model: SONNET, route: 'cli' })
    expect(bar).toMatchObject({ ok: true, model: SONNET, route: 'cli' })
  })

  it('never returns Opus or any other id', async () => {
    for (const extra of [false, true]) {
      const result = await policy(extra)
      expect(result.ok).toBe(true)
      if (result.ok) {
        expect(result.model).not.toMatch(/opus/i)
        expect([HAIKU, SONNET]).toContain(result.model)
      }
    }
  })

  it('does not escalate when nothing can run the ask', async () => {
    const mod = await import('./interactive-surface-model')
    const missing = mod.interactiveSurfaceModel({ extraHardThinking: false })
    expect(missing.ok).toBe(false)
    if (!missing.ok) {
      expect(missing.error.length).toBeGreaterThan(0)
      expect(missing.error).not.toMatch(/opus/i)
    }
  })

  it('the preference is one persisted setting, default off', () => {
    expect(PROVIDERS.anthropic.models).toContain('claude-haiku-4-5-20251001')
    expect(PROVIDERS.anthropic.models).toContain(SONNET)
    expect(PROVIDERS['claude-cli'].models).toContain('haiku')
    expect(PROVIDERS['claude-cli'].models).toContain('sonnet')
    const fresh = PublicSettingsSchema.parse({
      ...DEFAULT_SETTINGS,
      hasApiKey: false,
      providerReady: false,
      visionReady: false,
      hasKeys: {},
      hasEncryption: true,
      resolvedMeetingsFolder: ''
    })
    expect(fresh.extraHardThinking).toBe(false)
    const saved = PublicSettingsSchema.parse({ ...fresh, extraHardThinking: true })
    expect(saved.extraHardThinking).toBe(true)
    expect(PublicSettingsSchema.parse({ ...saved, extraHardThinking: false }).extraHardThinking).toBe(false)
  })

  it('each surface calls the function once and nowhere else decides the id', () => {
    const route = readFileSync(join(__dirname, '../main/ask-route.ts'), 'utf8')
    const calls = route.match(/interactiveSurfaceModel\(/g) ?? []
    expect(calls).toHaveLength(3)
    expect(route).toMatch(/req\.mode === 'suggest'[\s\S]{0,120}interactiveSurfaceModel\(/)
    expect(route).toMatch(/req\.mode === 'answer' \|\| req\.mode === 'vision'[\s\S]{0,160}interactiveSurfaceModel\(/)
    const fn = readFileSync(join(__dirname, 'interactive-surface-model.ts'), 'utf8')
    expect(fn).not.toMatch(/routeTier|resolveModelTier|portalFundedCloudflareModel/)
    const index = readFileSync(join(__dirname, '../main/index.ts'), 'utf8')
    expect(index).not.toMatch(/interactiveSurfaceModel\(/)
    expect(index).toMatch(/if \(!coachAskModel\(route\.lockedModel\)\) return false/)
    expect(route).toMatch(/function coachAskModel[\s\S]{0,220}return !lockedModel/)
    expect(index).toMatch(/route\.surfaceProvider/)
  })
})
