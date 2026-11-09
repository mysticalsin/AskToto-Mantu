import type { SpeechPackComponentSnapshot, SpeechPackSnapshot } from '@shared/speech-pack'
import type { PackageRuntimeContract } from './package-contract'
import { resolveOptionalRuntimeReadiness, runtimeIdsForEngine } from './runtime-components'

type Engine = 'whisper' | 'parakeet' | 'apple'
export type EngineReadinessState = SpeechPackSnapshot['engineReadiness']['state']

export interface EngineStateInput {
  selectedEngine: Engine
  packageContract: PackageRuntimeContract
  selectedRow: SpeechPackComponentSnapshot | undefined
  engineRuntimeReady?: (engine: Engine) => boolean | Promise<boolean>
  engineModelReady?: (engine: Engine) => boolean | Promise<boolean>
}

/** Readiness of the selected engine for the snapshot; every throw reads as not ready. */
export async function resolveEngineReadinessState(input: EngineStateInput): Promise<EngineReadinessState> {
  const { selectedEngine, packageContract, selectedRow, engineRuntimeReady, engineModelReady } = input
  if (selectedEngine === 'apple') return process.platform === 'darwin' ? 'ready' : 'unavailable'
  if (packageContract.status === 'invalid') return 'incompatible'
  const runtimeComponentId = runtimeIdsForEngine(selectedEngine)[0]
  const runtimeReadiness = runtimeComponentId
    ? resolveOptionalRuntimeReadiness(runtimeComponentId, packageContract)
    : 'ready'
  if (runtimeReadiness === 'incompatible') return 'incompatible'
  if (runtimeReadiness === 'not-configured') return 'not-configured'
  const fromRow = (): EngineReadinessState =>
    selectedRow?.state === 'repair-needed' ? 'repair-needed' : selectedRow?.state === 'ready' ? 'ready' : 'model-needed'
  if (engineRuntimeReady) {
    try {
      if (!(await engineRuntimeReady(selectedEngine))) return 'runtime-needed'
      if (engineModelReady) return (await engineModelReady(selectedEngine)) ? 'ready' : 'model-needed'
      return fromRow()
    } catch {
      return 'runtime-needed'
    }
  }
  if (engineModelReady) {
    try {
      return (await engineModelReady(selectedEngine)) ? 'ready' : 'model-needed'
    } catch {
      return 'model-needed'
    }
  }
  return fromRow()
}
