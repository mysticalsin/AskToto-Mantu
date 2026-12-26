import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEVICE_TIERS, DEVICE_TIER_ARG_PREFIX, deviceTierArg } from '@shared/perf-onboarding-compositor'
import { readModuleSource } from '../test-helpers/module-source'

/**
 * 004 FR-002 (coach window and dictation HUD): main passes the tier as a launch argument and the sandboxed preload
 * bridges it as window.metisPerf, which installQualityTier reads. The preloads inline the parse (a value import
 * shared across preload entries would split a chunk a sandboxed preload cannot require()).
 */
const exposed: Array<{ key: string; api: unknown }> = []
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: (key: string, api: unknown) => exposed.push({ key, api }) },
  ipcRenderer: { invoke: vi.fn(() => Promise.resolve(undefined)), on: vi.fn(), send: vi.fn(), removeListener: vi.fn() }
}))

const realArgv = process.argv
afterEach(() => {
  process.argv = realArgv
  exposed.length = 0
  vi.resetModules()
})

async function load(file: 'coach' | 'dictation-hud', args: string[]): Promise<void> {
  vi.resetModules()
  exposed.length = 0
  process.argv = [...realArgv, ...args]
  await import(`./${file}`)
}

describe.each(['coach', 'dictation-hud'] as const)('004-US2-AS6: the %s preload bridges the device tier', (file) => {
  it('004-US2-AS6: exposes metisPerf with the tier when argv carries it', async () => {
    for (const tier of DEVICE_TIERS) {
      await load(file, [deviceTierArg(tier)])
      expect(exposed.find((e) => e.key === 'metisPerf')?.api).toEqual({ deviceTier: tier })
    }
  })

  it('004-US2-AS6: does not expose metisPerf without the argument or with an unknown tier', async () => {
    await load(file, [])
    expect(exposed.some((e) => e.key === 'metisPerf')).toBe(false)
    await load(file, [`${DEVICE_TIER_ARG_PREFIX}turbo`])
    expect(exposed.some((e) => e.key === 'metisPerf')).toBe(false)
  })

  it('004-US2-AS6: keeps its literals equal to the shared ones and imports nothing from shared', () => {
    const src = readModuleSource(__dirname, `./${file}`).text
    expect(src).toContain(`const TIER_ARG = '${DEVICE_TIER_ARG_PREFIX}'`)
    expect(src).toContain(`const TIERS = [${DEVICE_TIERS.map((t) => `'${t}'`).join(', ')}]`)
    expect(src).not.toMatch(/from ['"]@shared|from ['"]\.\.\/shared/)
  })
})
