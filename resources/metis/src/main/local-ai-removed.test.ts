import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, IPC, SettingsSchema } from '@shared/ipc'
import { validSettingsKeysOnly } from './fresh-lean-speech-defaults'
import { localPrewarmEligible } from './llm/local-routing'
import { registerExplicitLocalModelEnsure } from './ipc/local-model-provisioning'
import type { ExplicitLocalModelSettingsSnapshot } from './local-model-provisioning'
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

  it('the runtime never prewarms for a profile that asked for local', () => {
    const settings = SettingsSchema.parse({ ...DEFAULT_SETTINGS, localLlm: enabledLocal })
    expect(settings.localLlm.enabled).toBe(false)
    expect(localPrewarmEligible(settings, null, true, 64)).toBe(false)
  })
})

describe('Local AI is removed: the model download does nothing', () => {
  it('localModels:ensure refuses even when every admission check would pass', async () => {
    const snapshot: ExplicitLocalModelSettingsSnapshot = {
      settings: {
        localLlm: enabledLocal,
        enterpriseLive: DEFAULT_SETTINGS.enterpriseLive,
        operatorUrl: '',
        operatorIngestSecret: '',
        operatorLicenseToken: ''
      },
      readable: true,
      allowedProviders: null,
      modelPolicy: { status: 'unmanaged', identity: 'policy-1' }
    }
    const handlers = new Map<string, (event: Electron.IpcMainInvokeEvent) => Promise<unknown>>()
    const ipcMain = {
      handle: vi.fn((channel: string, handler: (event: Electron.IpcMainInvokeEvent) => Promise<unknown>) => {
        handlers.set(channel, handler)
      })
    }
    const ensure = vi.fn(async () => true)
    const onReady = vi.fn()
    const readSettings = vi.fn(async () => snapshot)
    registerExplicitLocalModelEnsure({
      ipcMain,
      assertMainWindow: vi.fn(),
      runtimeAvailable: async () => true,
      captureActive: () => false,
      captureIdentity: () => 'capture-1',
      localModelIdentity: () => 'model-1',
      currentModelPolicyIdentity: () => 'policy-1',
      readSettings,
      ensure,
      onReady,
      onFailure: vi.fn()
    })
    const handler = handlers.get(IPC.localModelsEnsure)
    if (!handler) throw new Error('ensure handler was not registered')
    await expect(handler({} as Electron.IpcMainInvokeEvent)).resolves.toEqual({ ok: false })
    expect(ensure).not.toHaveBeenCalled()
    expect(onReady).not.toHaveBeenCalled()
  })
})

describe('Local AI is removed: routing and modules', () => {
  const ask = (mode: 'suggest' | 'summary' | 'vision' | 'answer') => ({
    id: 'a',
    mode,
    prompt: 'What is the plan?',
    history: []
  })

  it.each(['suggest', 'summary', 'vision', 'answer'] as const)(
    'planAsk never plans an on-device first attempt for %s, even with local and routing mode local set raw',
    (mode) => {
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
    }
  )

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
