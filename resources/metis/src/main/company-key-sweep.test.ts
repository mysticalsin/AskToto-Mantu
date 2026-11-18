import { beforeEach, describe, expect, it, vi } from 'vitest'

const audits = vi.hoisted(() => [] as unknown[][])
vi.mock('./logger', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./logger')>()),
  auditLog: (...args: unknown[]) => {
    audits.push(args)
  }
}))

import { sweepPersonalLlmKeys, type CompanyKeySweepDeps } from './company-key-sweep'

const PROFILE = [
  'key-openai.bin',
  'key-cloudflare.bin',
  'key-dust.bin',
  'key-soniox.bin',
  'key-mcp-plane.bin',
  'dust-refresh.bin'
]

function deps(over: Partial<CompanyKeySweepDeps> = {}): CompanyKeySweepDeps {
  return {
    listProfileFiles: vi.fn(async () => PROFILE),
    disconnect: vi.fn(async () => ({})),
    resetCloudflareSettings: vi.fn(() => false),
    removeLocalModels: vi.fn(async () => false),
    ...over
  }
}

beforeEach(() => {
  audits.length = 0
})

describe('sweepPersonalLlmKeys', () => {
  it('disconnects exactly the personal LLM providers and leaves Dust, speech and connector files alone', async () => {
    const d = deps()
    const result = await sweepPersonalLlmKeys(d)
    const called = vi.mocked(d.disconnect).mock.calls.map(([p]) => p)
    expect(called).toEqual(['openai', 'cloudflare'])
    expect(result).toEqual({ removed: ['openai', 'cloudflare'], settingsReset: false, modelsRemoved: false, failed: 0 })
  })

  it('writes one audit line with ids and counts only', async () => {
    await sweepPersonalLlmKeys(
      deps({ resetCloudflareSettings: vi.fn(() => true), removeLocalModels: vi.fn(async () => true) })
    )
    expect(audits).toHaveLength(1)
    const [event, detail] = audits[0] as [string, Record<string, unknown>]
    expect(event).toBe('credential.cleanup')
    expect(detail).toMatchObject({
      trigger: 'companyUpgrade',
      providers: ['openai', 'cloudflare'],
      settingsReset: true,
      modelsRemoved: true,
      failed: 0
    })
    expect(JSON.stringify(detail)).not.toMatch(/\.bin|\//)
  })

  it('is silent when no personal key, setting or model folder is left', async () => {
    const d = deps({ listProfileFiles: vi.fn(async () => ['key-dust.bin', 'key-soniox.bin', 'dust-refresh.bin']) })
    const result = await sweepPersonalLlmKeys(d)
    expect(d.disconnect).not.toHaveBeenCalled()
    expect(audits).toHaveLength(0)
    expect(result).toEqual({ removed: [], settingsReset: false, modelsRemoved: false, failed: 0 })
  })

  it('counts a failed disconnect and still runs the rest', async () => {
    const disconnect = vi.fn(async (p: string) => {
      if (p === 'openai') throw new Error('locked')
      return {}
    })
    const d = deps({ disconnect })
    const result = await sweepPersonalLlmKeys(d)
    expect(disconnect).toHaveBeenCalledTimes(2)
    expect(result.failed).toBe(1)
    expect(result.removed).toEqual(['cloudflare'])
    expect(d.resetCloudflareSettings).toHaveBeenCalledTimes(1)
    expect(d.removeLocalModels).toHaveBeenCalledTimes(1)
  })

  it('still resets settings and removes models when the profile cannot be listed', async () => {
    const d = deps({
      listProfileFiles: vi.fn(async () => {
        throw new Error('no folder')
      }),
      resetCloudflareSettings: vi.fn(() => true)
    })
    const result = await sweepPersonalLlmKeys(d)
    expect(result.failed).toBe(1)
    expect(result.settingsReset).toBe(true)
    expect(d.disconnect).not.toHaveBeenCalled()
  })
})
