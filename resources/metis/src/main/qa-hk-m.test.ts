import { describe, expect, it, vi } from 'vitest'
import {
  HK_M_SCENARIOS,
  hkMScenarioFromEnv,
  hkMSetupFailedDetail,
  productionHkMDeps,
  runHkMScenario,
  type HkMDeps,
  type HkMModules
} from './qa-hk-m'

function fakeDeps(overrides: Partial<HkMDeps> = {}): HkMDeps & { order: string[] } {
  const order: string[] = []
  return {
    order,
    audit: vi.fn((event) => void order.push(`audit:${event}`)),
    holdFfmpegDecode: vi.fn(async () => void order.push('ffmpeg-producing')),
    writeRegistryUntilKilled: vi.fn(() => void order.push('registry-loop')),
    onError: vi.fn(),
    ...overrides
  }
}

describe('hk-m scenario list', () => {
  it('lists only rows that still have work to hold open', () => {
    expect([...HK_M_SCENARIOS]).toEqual(['idle', 'ffmpeg-import', 'registry-write'])
  })

  it('no longer accepts the retired model rows from the environment', () => {
    for (const retired of ['model-starting', 'active-inference']) {
      expect(hkMScenarioFromEnv({ ASKTOTO_USERDATA: '/qa-profile', METIS_HK_M_SCENARIO: retired }, true)).toBeNull()
    }
  })
})

describe('hkMScenarioFromEnv', () => {
  it('is inert unless packaged, on an isolated profile, and naming a known row', () => {
    const env = { ASKTOTO_USERDATA: '/qa-profile', METIS_HK_M_SCENARIO: 'ffmpeg-import' }
    expect(hkMScenarioFromEnv(env, true)).toBe('ffmpeg-import')
    expect(hkMScenarioFromEnv(env, false)).toBeNull()
    expect(hkMScenarioFromEnv({ METIS_HK_M_SCENARIO: 'ffmpeg-import' }, true)).toBeNull()
    expect(hkMScenarioFromEnv({ ...env, METIS_HK_M_SCENARIO: 'other' }, true)).toBeNull()
    expect(hkMScenarioFromEnv({ ASKTOTO_USERDATA: '/qa-profile' }, true)).toBeNull()
  })

  it('accepts every row the harness drives', () => {
    for (const scenario of HK_M_SCENARIOS) {
      expect(hkMScenarioFromEnv({ ASKTOTO_USERDATA: '/qa-profile', METIS_HK_M_SCENARIO: scenario }, true)).toBe(
        scenario
      )
    }
  })
})

describe('runHkMScenario', () => {
  it('idle does nothing', async () => {
    const deps = fakeDeps()
    await runHkMScenario('idle', deps)
    expect(deps.order).toEqual([])
  })

  it('ffmpeg-import marks only once the decoder is producing', async () => {
    const deps = fakeDeps()
    await runHkMScenario('ffmpeg-import', deps)
    expect(deps.order).toEqual(['ffmpeg-producing', 'audit:hk-m.ffmpeg-import'])
  })

  it('registry-write marks, then keeps writing', async () => {
    const deps = fakeDeps()
    await runHkMScenario('registry-write', deps)
    expect(deps.order).toEqual(['audit:hk-m.registry-write', 'registry-loop'])
  })

  it('reports a failed row instead of stamping its marker', async () => {
    const failure = new Error('bundled ffmpeg missing')
    const deps = fakeDeps({ holdFfmpegDecode: vi.fn(async () => Promise.reject(failure)) })
    await runHkMScenario('ffmpeg-import', deps)
    expect(deps.audit).not.toHaveBeenCalled()
    expect(deps.onError).toHaveBeenCalledWith('ffmpeg-import', failure)
  })
})

describe('hkMSetupFailedDetail', () => {
  it('carries the row and the Error class name, never the message', () => {
    class DecoderMissingError extends Error {
      constructor() {
        super('The decoder at /Users/someone/ffmpeg is missing.')
        this.name = 'DecoderMissingError'
      }
    }
    const detail = hkMSetupFailedDetail('ffmpeg-import', new DecoderMissingError())
    expect(detail).toEqual({ row: 'ffmpeg-import', error: 'DecoderMissingError' })
    expect(JSON.stringify(detail)).not.toMatch(/Users|missing/)
  })

  it('never lets a crafted name or a non-Error value carry content', () => {
    const crafted = Object.assign(new Error('x'), { name: '/Users/someone/clip.wav failed' })
    expect(hkMSetupFailedDetail('ffmpeg-import', crafted)).toEqual({ row: 'ffmpeg-import', error: 'Error' })
    expect(hkMSetupFailedDetail('ffmpeg-import', 'transcript text')).toEqual({
      row: 'ffmpeg-import',
      error: 'NonError'
    })
  })
})

describe('productionHkMDeps', () => {
  it('drives only the rows that remain, with no model hooks', () => {
    const modules = {
      bundledFfmpegPath: vi.fn(),
      startFfmpegDecode: vi.fn(),
      recordSidecarIntent: vi.fn()
    } as unknown as HkMModules
    const deps = productionHkMDeps(modules, vi.fn(), vi.fn(), '/qa-profile', '/resources')
    expect(Object.keys(deps).sort()).toEqual(['audit', 'holdFfmpegDecode', 'onError', 'writeRegistryUntilKilled'])
  })
})
