import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PackageRuntimeContract } from './package-contract'

vi.mock('electron', () => ({ app: { isPackaged: true } }))

const leanContract = (over: Record<string, unknown> = {}): PackageRuntimeContract => ({
  status: 'verified',
  profile: 'lean',
  inventory: {
    schema: 1,
    profile: 'lean',
    platform: process.platform as 'darwin',
    arch: process.arch as 'arm64',
    appVersion: '2.12.0',
    electronVersion: process.versions.electron,
    sourceCommit: 'a'.repeat(40),
    coreFiles: [],
    identity: 'b'.repeat(64),
    ...over
  } as never
})

async function load(contract: PackageRuntimeContract) {
  vi.resetModules()
  const state = await import('./package-runtime-state')
  state.configurePackageRuntimeContractProvider(async () => contract)
  return state
}

afterEach(() => vi.resetModules())

describe('package runtime closure', () => {
  it('admits the Parakeet runtime on a lean package that matches the running target, but not the legacy closure', async () => {
    const state = await load(leanContract())
    expect(await state.packagedParakeetRuntimeAvailable()).toBe(true)
    await expect(state.assertPackagedParakeetRuntime()).resolves.toBeUndefined()
    expect(await state.legacyRuntimeClosureAvailable()).toBe(false)
    await expect(state.assertLegacyRuntimeClosure('asr')).rejects.toThrow(/not configured/)
    await expect(state.assertLegacyRuntimeClosure('speaker embedding')).rejects.toThrow(/not configured/)
    await expect(state.assertLegacyRuntimeClosure('local LLM')).rejects.toThrow(/not configured/)
  })

  it('refuses the Parakeet runtime on a lean package built for another architecture', async () => {
    const state = await load(leanContract({ arch: process.arch === 'arm64' ? 'x64' : 'arm64' }))
    expect(await state.packagedParakeetRuntimeAvailable()).toBe(false)
    await expect(state.assertPackagedParakeetRuntime()).rejects.toThrow(/not configured/)
  })

  it('keeps the established closure for full and development packages and refuses an invalid contract', async () => {
    expect(
      await (
        await load({ status: 'development', profile: 'development', inventory: null })
      ).packagedParakeetRuntimeAvailable()
    ).toBe(true)
    expect(
      await (await load({ status: 'legacy-full', profile: 'full', inventory: null })).packagedParakeetRuntimeAvailable()
    ).toBe(true)
    expect(
      await (
        await load({ status: 'invalid', reason: 'inventory-invalid', profile: null, inventory: null })
      ).packagedParakeetRuntimeAvailable()
    ).toBe(false)
  })
})
