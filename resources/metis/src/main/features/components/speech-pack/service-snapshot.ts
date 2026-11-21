/**
 * service-snapshot.ts: the speech-pack status snapshot.
 * Moved unchanged from service.ts. The engine and progress readers see the service's current values.
 */
import {
  SpeechPackSnapshotSchema,
  type SpeechPackComponentSnapshot,
  type SpeechPackProgress,
  type SpeechPackSnapshot
} from '@shared/speech-pack'
import type { SpeechPackEngine } from './engine'
import { componentDownloadBytes, type SpeechPackComponent, type SpeechPackComponentId } from './manifest'
import { finiteState, selectedId, sourceHost } from './service-helpers'
import { resolveEngineReadinessState } from './service-engine-state'
import { componentManifestIdentity, resolveSpeechPack } from './resolver'
import type { PackageRuntimeContract } from './package-contract'
import { installedOptionalComponents, readLocalModelFacts, resolveOptionalComponents } from './optional-components'
import { resolveOptionalRuntimeReadiness, runtimeIdsForEngine, runtimeIdsForLocalLlm } from './runtime-components'
import type { SpeechPackServiceOptions } from './service-options'

export interface SpeechPackSnapshotHost {
  options: SpeechPackServiceOptions
  components: readonly SpeechPackComponent[]
  repairVerified: Set<SpeechPackComponentId>
  featureEnabled: () => boolean
  engine: () => SpeechPackEngine | null
  currentProgress: () => SpeechPackProgress | null
  currentPackageContract: () => Promise<PackageRuntimeContract>
}

export function createSpeechPackSnapshot(host: SpeechPackSnapshotHost) {
  const options = host.options
  const components = host.components
  const repairVerified = host.repairVerified
  const featureEnabled = host.featureEnabled
  const currentPackageContract = host.currentPackageContract
  const snapshot = async (): Promise<SpeechPackSnapshot> => {
    const packageContract = await currentPackageContract()
    const profile = packageContract.profile
    const rows = await Promise.all(
      components.map(async (component): Promise<SpeechPackComponentSnapshot> => {
        const resolved = await resolveSpeechPack(options.rootDir, component)
        if (resolved.status !== 'ready') repairVerified.delete(component.id)
        const state = host.engine()?.getState(component.id)
        const transient = state && state.status !== 'not-installed' && state.status !== 'ready'
        return {
          componentId: component.id,
          manifestIdentity: componentManifestIdentity(component),
          version: component.version,
          state: sourceHost(component) === null ? 'not-configured' : transient ? finiteState(state) : resolved.status,
          downloadBytes: componentDownloadBytes(component),
          installedBytes: component.files.reduce((sum, file) => sum + file.bytes, 0),
          sourceHost: sourceHost(component),
          integrity: repairVerified.has(component.id) ? 'freshly-hash-verified-and-self-tested' : resolved.evidence,
          ...(state?.status === 'error' && state.requiredBytes !== undefined
            ? { requiredBytes: state.requiredBytes }
            : {}),
          ...(state?.status === 'error' && state.freeBytes !== undefined ? { freeBytes: state.freeBytes } : {})
        }
      })
    )
    // Read selection only after metadata I/O so a slow result cannot pair old engine state with new progress.
    const selectedEngine = options.selectedEngine()
    const selectedIdentity = options.selectionIdentity?.() ?? selectedEngine
    const selectedComponent = selectedId(selectedEngine)
    const selectedRow = selectedComponent ? rows.find((row) => row.componentId === selectedComponent) : undefined
    const runtimeComponentIds = runtimeIdsForEngine(selectedEngine)
    let engineState = await resolveEngineReadinessState({
      selectedEngine,
      packageContract,
      selectedRow,
      engineRuntimeReady: options.engineRuntimeReady,
      engineModelReady: options.engineModelReady
    })
    if (selectedIdentity !== (options.selectionIdentity?.() ?? options.selectedEngine())) engineState = 'unavailable'
    return SpeechPackSnapshotSchema.parse({
      featureEnabled: featureEnabled(),
      profile,
      profileError: packageContract.status === 'invalid' ? 'invalid-profile' : null,
      selectedEngine,
      selectedComponent,
      packageProfile: {
        status: packageContract.status,
        profile,
        identity: packageContract.status === 'verified' ? packageContract.inventory.identity : null,
        platform: packageContract.status === 'verified' ? packageContract.inventory.platform : null,
        arch: packageContract.status === 'verified' ? packageContract.inventory.arch : null,
        reason: packageContract.status === 'invalid' ? packageContract.reason : null
      },
      engineReadiness: {
        engine: selectedEngine,
        state: engineState,
        modelComponentId: selectedComponent,
        runtimeComponentIds
      },
      optionalRuntimeReadiness: {
        speakerEmbedding: resolveOptionalRuntimeReadiness('runtime.speaker-embedding', packageContract),
        localLlm: resolveOptionalRuntimeReadiness(runtimeIdsForLocalLlm()[0], packageContract)
      },
      components: rows,
      optionalComponents: resolveOptionalComponents({
        contract: packageContract,
        installed: installedOptionalComponents(rows),
        speechRows: rows,
        localModel: readLocalModelFacts(options.localModelFacts)
      }),
      backup: options.backupStatus?.() ?? undefined,
      progress: host.currentProgress()
    })
  }
  return snapshot
}
