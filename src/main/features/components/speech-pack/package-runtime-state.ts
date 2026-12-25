import type { PackageRuntimeContract, PackageRuntimeContractProvider } from './package-contract'
import { resolveOptionalRuntimeReadiness } from './runtime-components'
import { app } from 'electron'

let loadContract: PackageRuntimeContractProvider | (() => Promise<PackageRuntimeContract>) | null = null

/** Installed by the main startup boundary before ASR/LLM consumers can run. */
export function configurePackageRuntimeContractProvider(provider: () => Promise<PackageRuntimeContract>): void {
  if (loadContract && loadContract !== provider)
    throw new Error('Package runtime contract provider is already configured.')
  loadContract = provider
}

/** Consumers reuse startup-validated package facts; an unconfigured boundary fails closed. */
export async function getPackageRuntimeContract(): Promise<PackageRuntimeContract> {
  if (!loadContract) {
    if (!app.isPackaged) return { status: 'development', profile: 'development', inventory: null }
    return { status: 'invalid', reason: 'inventory-invalid', profile: null, inventory: null }
  }
  try {
    return await loadContract()
  } catch {
    return { status: 'invalid', reason: 'inventory-invalid', profile: null, inventory: null }
  }
}

const damagedListeners = new Set<() => void>()

/** For what is started on the first answer: called when the check of the files then finds the package damaged. */
export function onPackageDamaged(listener: () => void): void {
  damagedListeners.add(listener)
}

/** Reads every file the package lists. Started once per launch, from the boot-work queue; damage closes speech. */
export async function checkPackageFiles(mayGoOn: () => Promise<void>): Promise<void> {
  if (!loadContract || !('checkFiles' in loadContract)) return
  await loadContract.checkFiles(mayGoOn)
  if ((await loadContract()).status === 'invalid') for (const listener of damagedListeners) listener()
}

export async function legacyRuntimeClosureAvailable(): Promise<boolean> {
  const contract = await getPackageRuntimeContract()
  return contract.status !== 'invalid' && contract.profile !== 'lean'
}

export async function assertLegacyRuntimeClosure(feature: 'asr' | 'speaker embedding' | 'local LLM'): Promise<void> {
  if (!(await legacyRuntimeClosureAvailable())) {
    throw new Error(`The optional ${feature} runtime is not configured for this package.`)
  }
}

/**
 * The Parakeet runtime is carried by the package on lean (LS-2) and by the established closure on full/development.
 * Lean admits it only when the package inventory matches the running target.
 */
export async function packagedParakeetRuntimeAvailable(): Promise<boolean> {
  const contract = await getPackageRuntimeContract()
  if (contract.status === 'invalid') return false
  if (contract.profile !== 'lean') return true
  return resolveOptionalRuntimeReadiness('runtime.asr-sherpa-onnx', contract) === 'ready'
}

export async function assertPackagedParakeetRuntime(): Promise<void> {
  if (!(await packagedParakeetRuntimeAvailable())) {
    throw new Error('The optional asr runtime is not configured for this package.')
  }
}
