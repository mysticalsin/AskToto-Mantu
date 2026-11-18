import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, SettingsSchema } from '@shared/ipc'
import { validSettingsKeysOnly } from './fresh-lean-speech-defaults'
import { resolveOptionalComponents } from './features/components/speech-pack/optional-components'
import type { OptionalRuntimeHostFacts } from './features/components/speech-pack/runtime-components'
import { planAsk, type AskPlanInput } from './ask-route'

vi.mock('electron')

const host: OptionalRuntimeHostFacts = {
  platform: 'darwin',
  arch: 'arm64',
  electronVersion: '43.8.3',
  napiVersion: '10',
  nodeAbi: '140',
  chromiumVersion: '140.0.0.0'
}

const enabledLocal = {
  enabled: true,
  modelId: 'qwen3.5-0.8b',
  useFor: { suggest: true, summary: true, vision: true },
  fallback: true
}

type LocalFlags = { enabled: boolean; fallback: boolean }

describe('Local AI is removed: settings writes and managed policy', () => {
  it('a settings write that enables local or routes to local is coerced off', () => {
    const clean = validSettingsKeysOnly({ localLlm: enabledLocal, routingMode: 'local' })
    expect((clean.localLlm as LocalFlags).enabled).toBe(false)
    expect((clean.localLlm as LocalFlags).fallback).toBe(false)
    expect(clean.routingMode).toBe('api')
  })

  it('a managed policy that enables local goes through the same coercion', () => {
    const clean = validSettingsKeysOnly({ localLlm: enabledLocal, routingMode: 'auto' })
    expect((clean.localLlm as LocalFlags).enabled).toBe(false)
    expect(clean.routingMode).toBe('api')
  })

  it('a parsed profile that asked for local has local off', () => {
    const settings = SettingsSchema.parse({ ...DEFAULT_SETTINGS, localLlm: enabledLocal })
    expect(settings.localLlm.enabled).toBe(false)
  })
})

describe('Local AI is removed: routing and modules', () => {
  const ask = (mode: 'suggest' | 'summary' | 'vision' | 'answer') => ({
    id: 'a',
    mode,
    prompt: 'What is the plan?',
    history: []
  })

  it.each([
    'suggest',
    'summary',
    'vision',
    'answer'
  ] as const)('planAsk never plans an on-device first attempt for %s, even with local and routing mode local set raw', (mode) => {
    const settings = {
      ...DEFAULT_SETTINGS,
      routingMode: 'local',
      localLlm: enabledLocal
    } as unknown as AskPlanInput['settings']
    const plan = planAsk({
      req: ask(mode) as AskPlanInput['req'],
      settings,
      allowed: null,
      orgAllowed: null,
      policy: null,
      metrics: { increment: vi.fn() }
    })
    expect(plan.localPrimaryEligible).toBe(false)
  })

  it('main carries no on-device runtime, routing, model or provisioning module', () => {
    const found = Object.keys(
      import.meta.glob([
        './llm/local*.ts',
        './llm/fm-runtime*.ts',
        './local-model-provisioning*.ts',
        './ipc/local-model-provisioning*.ts',
        '!./**/*.test.ts'
      ])
    ).sort()
    expect(found).toEqual([])
  })
})

describe('Local AI is removed: the optional components list', () => {
  const contract = { status: 'development', profile: 'development', inventory: null } as const

  it('does not list, offer or make installable the Métis local component', () => {
    const rows = resolveOptionalComponents({
      contract,
      host,
      installed: new Set(['local-llm']),
      localModel: { downloaded: true, source: 'download', reason: null, runtimeState: 'stopped' }
    })
    expect(rows.map((row) => row.id)).not.toContain('local-llm')
    expect(rows.map((row) => row.id)).toEqual(['whisper', 'parakeet'])
  })
})
