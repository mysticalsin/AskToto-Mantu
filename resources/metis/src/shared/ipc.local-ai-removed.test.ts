import { describe, expect, it } from 'vitest'
import { BaseSettingsSchema, DEFAULT_SETTINGS, SettingsSchema } from './ipc'

/** Local AI no longer exists for users: the settings layer is where it is made impossible. */
describe('Local AI is removed from the settings schema', () => {
  it('defaults local off and routing to the API', () => {
    expect(DEFAULT_SETTINGS.localLlm.enabled).toBe(false)
    expect(DEFAULT_SETTINGS.localLlm.fallback).toBe(false)
    expect(DEFAULT_SETTINGS.routingMode).toBe('api')
    const parsed = SettingsSchema.parse(DEFAULT_SETTINGS)
    expect(parsed.localLlm.enabled).toBe(false)
    expect(parsed.localLlm.fallback).toBe(false)
    expect(parsed.routingMode).toBe('api')
  })

  it('an absent localLlm or routingMode key loads off and api', () => {
    const { localLlm: _local, routingMode: _routing, ...sparse } = DEFAULT_SETTINGS
    const parsed = SettingsSchema.parse(sparse)
    expect(parsed.localLlm.enabled).toBe(false)
    expect(parsed.localLlm.fallback).toBe(false)
    expect(parsed.routingMode).toBe('api')
  })

  it('an upgraded profile that had Local AI on loads with local off and api routing', () => {
    const parsed = SettingsSchema.parse({
      ...DEFAULT_SETTINGS,
      localLlm: {
        enabled: true,
        modelId: 'qwen3.5-0.8b',
        useFor: { suggest: true, summary: true, vision: true },
        fallback: true
      },
      routingMode: 'local',
      brainConsolidation: { enabled: true, maxPassesPerDay: 2, preferLocal: true }
    })
    expect(parsed.localLlm.enabled).toBe(false)
    expect(parsed.localLlm.fallback).toBe(false)
    expect(parsed.localLlm.useFor).toEqual({ suggest: false, summary: false, vision: false })
    expect(parsed.brainConsolidation.preferLocal).toBe(false)
    expect(parsed.routingMode).toBe('api')
  })

  it.each(['local', 'auto'] as const)('migrates routingMode %s to api', (mode) => {
    expect(SettingsSchema.parse({ ...DEFAULT_SETTINGS, routingMode: mode }).routingMode).toBe('api')
    expect(BaseSettingsSchema.shape.routingMode.parse(mode)).toBe('api')
  })

  it('a field-level write that tries to enable local is coerced off', () => {
    const local = BaseSettingsSchema.shape.localLlm.parse({
      enabled: true,
      modelId: 'qwen3.5-0.8b',
      useFor: { suggest: true, summary: false, vision: false },
      fallback: true
    })
    expect(local.enabled).toBe(false)
    expect(local.fallback).toBe(false)
    expect(BaseSettingsSchema.shape.localLlm.parse({ enabled: true, modelId: 'qwen3.5-0.8b' }).enabled).toBe(false)
  })
})
