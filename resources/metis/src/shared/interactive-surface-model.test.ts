/**
 * Coach and top bar share one model preference.
 * Off: Claude Haiku. On: Claude Sonnet. Opus is never reachable. No escalation.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, PublicSettingsSchema } from './ipc'
import { PROVIDERS } from './providers'

const HAIKU = 'claude-haiku-4-5-20251001'
const SONNET = 'claude-sonnet-4-6'

async function policy(extraHardThinking: boolean, catalog?: readonly string[]) {
  const mod = await import('./interactive-surface-model')
  return mod.interactiveSurfaceModel(extraHardThinking, catalog)
}

describe('interactive surface model', () => {
  it('defaults both surfaces to Haiku', async () => {
    const coach = await policy(false)
    const bar = await policy(false)
    expect(coach).toEqual({ ok: true, model: HAIKU })
    expect(bar).toEqual(coach)
  })

  it('Extra hard thinking routes both surfaces to Sonnet', async () => {
    const coach = await policy(true)
    const bar = await policy(true)
    expect(coach).toEqual({ ok: true, model: SONNET })
    expect(bar).toEqual(coach)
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

  it('does not escalate when Haiku is missing from the catalog', async () => {
    const missing = await policy(false, [SONNET, 'claude-opus-4-8'])
    expect(missing.ok).toBe(false)
    if (!missing.ok) {
      expect(missing.error.length).toBeGreaterThan(0)
      expect(missing.error).not.toMatch(/opus/i)
    }
    const onlyOpus = await policy(false, ['claude-opus-4-8'])
    expect(onlyOpus.ok).toBe(false)
  })

  it('the preference is one persisted setting, default off', () => {
    expect(PROVIDERS.anthropic.models).toContain(HAIKU)
    expect(PROVIDERS.anthropic.models).toContain(SONNET)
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
    expect(calls).toHaveLength(2)
    expect(route).toMatch(/req\.mode === 'suggest'[\s\S]{0,120}interactiveSurfaceModel\(/)
    expect(route).toMatch(/req\.mode === 'answer' \|\| req\.mode === 'vision'[\s\S]{0,160}interactiveSurfaceModel\(/)
    const fn = readFileSync(join(__dirname, 'interactive-surface-model.ts'), 'utf8')
    expect(fn).not.toMatch(/routeTier|resolveModelTier|portalFundedCloudflareModel/)
    const index = readFileSync(join(__dirname, '../main/index.ts'), 'utf8')
    expect(index).not.toMatch(/interactiveSurfaceModel\(/)
    expect(index).toMatch(/if \(route\.lockedModel\) return false/)
    expect(index).toMatch(/route\.lockedModel\s*\?\s*'anthropic'/)
  })
})
