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

/** A profile folder that loses a key file when its provider is disconnected, unless `stuck` names it. */
function deps(over: Partial<CompanyKeySweepDeps> = {}, files: string[] = PROFILE, stuck: string[] = []) {
  let present = [...files]
  const disconnect = vi.fn(async (p: string) => {
    if (!stuck.includes(p)) present = present.filter((n) => n !== `key-${p}.bin`)
    return {}
  })
  const d: CompanyKeySweepDeps = {
    listProfileFiles: vi.fn(async () => [...present]),
    disconnect,
    removeLocalModels: vi.fn(async () => false),
    ...over
  }
  return d
}

beforeEach(() => {
  audits.length = 0
})

describe('sweepPersonalLlmKeys', () => {
  it('disconnects the personal LLM providers and leaves Dust, speech and connector files alone', async () => {
    const d = deps()
    const result = await sweepPersonalLlmKeys(d)
    expect(vi.mocked(d.disconnect).mock.calls.map(([p]) => p)).toEqual(['openai'])
    expect(result).toEqual({ removed: ['openai'], modelsRemoved: false, failed: 0 })
  })

  it('spares the Cloudflare key file, which also holds the direct speech token', async () => {
    const d = deps({}, ['key-cloudflare.bin'])
    const result = await sweepPersonalLlmKeys(d)
    expect(d.disconnect).not.toHaveBeenCalled()
    expect(result.removed).toEqual([])
    expect(audits).toHaveLength(0)
  })

  it('writes one audit line with ids and counts only', async () => {
    await sweepPersonalLlmKeys(deps({ removeLocalModels: vi.fn(async () => true) }))
    expect(audits).toHaveLength(1)
    const [event, detail] = audits[0] as [string, Record<string, unknown>]
    expect(event).toBe('credential.cleanup')
    expect(detail).toMatchObject({ trigger: 'companyUpgrade', providers: ['openai'], modelsRemoved: true, failed: 0 })
    expect(JSON.stringify(detail)).not.toMatch(/\.bin|\//)
  })

  it('is silent when no personal key or model folder is left', async () => {
    const d = deps({}, ['key-dust.bin', 'key-soniox.bin', 'dust-refresh.bin'])
    const result = await sweepPersonalLlmKeys(d)
    expect(d.disconnect).not.toHaveBeenCalled()
    expect(audits).toHaveLength(0)
    expect(result).toEqual({ removed: [], modelsRemoved: false, failed: 0 })
  })

  it('counts a failed disconnect and still removes the model folder', async () => {
    const d = deps({}, ['key-openai.bin', 'key-anthropic.bin'])
    const removeFile = vi.mocked(d.disconnect).getMockImplementation()!
    vi.mocked(d.disconnect).mockImplementation(async (p) => {
      if (p === 'openai') throw new Error('locked')
      return removeFile(p)
    })
    const result = await sweepPersonalLlmKeys(d)
    expect(d.disconnect).toHaveBeenCalledTimes(2)
    expect(result.failed).toBe(1)
    expect(result.removed).toEqual(['anthropic'])
    expect(d.removeLocalModels).toHaveBeenCalledTimes(1)
  })

  it('does not count a key as removed while its file is still there', async () => {
    const d = deps({}, PROFILE, ['openai'])
    const result = await sweepPersonalLlmKeys(d)
    expect(result.removed).toEqual([])
    expect(result.failed).toBe(1)
    const [, detail] = audits[0] as [string, Record<string, unknown>]
    expect(detail).toMatchObject({ providers: [], failed: 1 })
  })

  it('leaves a record when every step fails', async () => {
    const d = deps({
      listProfileFiles: vi.fn(async () => {
        throw new Error('no folder')
      }),
      removeLocalModels: vi.fn(async () => {
        throw new Error('locked')
      })
    })
    const result = await sweepPersonalLlmKeys(d)
    expect(result).toEqual({ removed: [], modelsRemoved: false, failed: 2 })
    expect(audits).toHaveLength(1)
    expect((audits[0] as [string, Record<string, unknown>])[1]).toMatchObject({ failed: 2 })
  })
})
