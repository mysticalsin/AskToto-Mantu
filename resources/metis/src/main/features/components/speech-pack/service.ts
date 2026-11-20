import { randomUUID } from 'node:crypto'
import {
  SpeechPackActionRequestSchema,
  SpeechPackActionResultSchema,
  SpeechPackInstallWithPlanRequestSchema,
  SpeechPackPlanPreviewRequestSchema,
  SpeechPackPlanPreviewResultSchema,
  SpeechPackProgressSchema,
  SpeechPackSnapshotSchema,
  type SpeechPackActionRequest,
  type SpeechPackActionResult,
  type SpeechPackComponentSnapshot,
  type SpeechPackInstallWithPlanRequest,
  type SpeechPackPlanPreviewResult,
  type SpeechPackProgress,
  type SpeechPackSnapshot
} from '@shared/speech-pack'
import { availableBytesAtPath, nearestExistingPath, type DownloadTiming } from './download'
import type { SpeechPackServiceOptions } from './service-options'
export type { SpeechPackServiceOptions } from './service-options'
import { createSpeechPackPlanActions, type InstallPlanRecord } from './service-plan'
import { createSingleTransferWriter, driveModelProvisioning } from './model-provisioning'
import {
  provisioningAdmissionBlock,
  readProvisioningChoice,
  writeProvisioningChoice,
  type ProvisioningChoice
} from './model-provisioning-choice'
import { DISK_HEADROOM_BYTES } from './engine-types'
import { createSpeechPackSnapshot } from './service-snapshot'
import type { SpeechPackEngine } from './engine'
import { createSpeechPackEngine } from './engine'
import type { SpeechPackEvictResult } from '../offload/evict-pack'
import { speechPackEnabled } from './flag'
import {
  PARAKEET_TDT_V3_INT8,
  SPEECH_PACK_COMPONENTS,
  SELF_TEST_FIXTURE,
  componentBytes,
  componentDownloadBytes,
  type SpeechPackComponent,
  type SpeechPackComponentId
} from './manifest'
import { finiteState, selectedId, sourceHost } from './service-helpers'
import {
  transferStillAuthorized,
  type ActiveTransferAuthority,
  type RollbackAuthority,
  type TransferAuthorityProbe
} from './service-authority'
import {
  AUTO_BACKUP_COMPONENT_ID,
  createAutoBackupAdmission,
  interruptTransfer,
  selectionBoundIds
} from './service-auto-backup'
import { resolveEngineReadinessState } from './service-engine-state'
import { componentManifestIdentity, resolveSpeechPack } from './resolver'
import { runSpeechPackSelfTest } from './self-test'
import type { PriorReadyMarker } from './activation-authority'
import type { PackageRuntimeContract } from './package-contract'
import {
  installedOptionalComponents,
  readLocalModelFacts,
  resolveOptionalComponents,
  type LocalModelFacts
} from './optional-components'
import { resolveOptionalRuntimeReadiness, runtimeIdsForEngine, runtimeIdsForLocalLlm } from './runtime-components'

/** Explicit-consent-only service. Status is cheap and never creates the engine or touches the network. */
export function createSpeechPackService(options: SpeechPackServiceOptions) {
  const components = options.components ?? SPEECH_PACK_COMPONENTS
  const byId = new Map(components.map((component) => [component.id, component]))
  const createEngine = options.createEngine ?? createSpeechPackEngine
  const featureEnabled = options.featureEnabled ?? (() => speechPackEnabled())
  let engine: SpeechPackEngine | null = null
  let unsubscribe: (() => void) | null = null
  let currentProgress: SpeechPackProgress | null = null
  const activity = new Set<SpeechPackComponentId>()
  const activeAuthority = new Map<SpeechPackComponentId, ActiveTransferAuthority>()
  const rollbackAuthority = new Map<SpeechPackComponentId, RollbackAuthority>()
  const rollbackMarkerIdentity = new WeakMap<object, string | null>()
  const pendingAdmissions = new Map<SpeechPackComponentId, symbol>()
  let authorityRevision = 0
  let captureActive = false
  let closing = false
  let observedSelection: 'whisper' | 'parakeet' | 'apple' = options.selectedEngine()

  const policyAllows = (): boolean => {
    try {
      return options.policyAllowsTransfer() === true
    } catch {
      return false
    }
  }
  const listeners = new Set<(progress: SpeechPackProgress) => void>()
  const repairVerified = new Set<SpeechPackComponentId>()
  const resumeScope = randomUUID()
  let backupResumeScope: string | undefined
  const installPlans = new Map<string, InstallPlanRecord>()
  const writer = createSingleTransferWriter()
  let packageContractPromise: Promise<PackageRuntimeContract> | null = null

  const currentPolicyIdentity = (): string | null => {
    try {
      const identity = options.policyIdentity?.() ?? (policyAllows() ? 'allowed' : 'blocked')
      return typeof identity === 'string' && identity.length > 0 && identity.length <= 256 ? identity : null
    } catch {
      return null
    }
  }

  const currentSelectionIdentity = (): string | null => {
    try {
      const identity = options.selectionIdentity?.() ?? options.selectedEngine()
      return typeof identity === 'string' && identity.length > 0 && identity.length <= 256 ? identity : null
    } catch {
      return null
    }
  }

  const currentCaptureIdentity = (): string | null => {
    try {
      const identity = options.captureIdentity?.() ?? (isCaptureActive() ? null : 'inactive')
      return typeof identity === 'string' && identity.length > 0 && identity.length <= 256 ? identity : null
    } catch {
      return null
    }
  }
  const refreshAuthority = async (): Promise<boolean> => {
    try {
      return (await options.refreshAuthority?.()) !== false
    } catch {
      return false
    }
  }
  const refreshRollbackAuthority = async (): Promise<boolean> => {
    try {
      return (await options.refreshRollbackAuthority?.()) !== false
    } catch {
      return false
    }
  }
  const rollbackTicket = (id: SpeechPackComponentId, marker: PriorReadyMarker | null, transaction?: symbol) => {
    const authority = rollbackAuthority.get(id)
    if (
      !authority ||
      !transaction ||
      authority.transaction !== transaction ||
      authority.rootDir !== options.rootDir ||
      isCaptureActive() ||
      currentCaptureIdentity() !== authority.captureIdentity ||
      (activeAuthority.get(id)?.kind !== 'auto-backup' && currentSelectionIdentity() !== authority.selectionIdentity)
    )
      return null
    const identity = marker ? `${marker.version}:${marker.manifestIdentity}` : null
    const boundIdentity = rollbackMarkerIdentity.get(authority)
    if (boundIdentity === undefined) rollbackMarkerIdentity.set(authority, identity)
    return rollbackMarkerIdentity.get(authority) === identity ? authority : null
  }
  let observedSelectionIdentity = currentSelectionIdentity()
  let observedPolicyIdentity = currentPolicyIdentity()

  const isCaptureActive = (): boolean => {
    if (captureActive) return true
    try {
      return options.captureActive?.() ?? false
    } catch {
      return true
    }
  }

  const authorityProbe: TransferAuthorityProbe = {
    activeAuthority,
    activity,
    policyAllows,
    currentPolicyIdentity,
    isCaptureActive,
    currentCaptureIdentity,
    selectedEngine: () => options.selectedEngine(),
    currentSelectionIdentity
  }

  const getEngine = (): SpeechPackEngine => {
    if (engine) return engine
    engine = createEngine({
      rootDir: options.rootDir,
      fixtureWavPath: options.fixtureWavPath,
      fixture: SELF_TEST_FIXTURE,
      selfTest: runSpeechPackSelfTest,
      components,
      timing: options.engineTiming,
      // The lean backup persists its scope so a partial it wrote in an earlier launch resumes; any other scope restarts.
      get resumeScope() {
        return backupResumeScope ?? resumeScope
      },
      authorizeTransfer: (id) => transferStillAuthorized(authorityProbe, id),
      authorizeActivation: async (id) => {
        if (!(await refreshAuthority())) return false
        return transferStillAuthorized(authorityProbe, id)
      },
      authorizeRollback: async (id, marker, transaction) => {
        const ticket = rollbackTicket(id, marker, transaction)
        if (!ticket || !(await refreshRollbackAuthority())) return false
        let currentPackage: PackageRuntimeContract
        try {
          currentPackage = await currentPackageContract()
        } catch {
          return false
        }
        return (
          currentPackage.status === ticket.packageStatus &&
          (currentPackage.status === 'verified' ? currentPackage.inventory.identity : null) ===
            ticket.packageIdentity &&
          rollbackAuthority.get(id) === ticket &&
          rollbackTicket(id, marker, transaction) === ticket
        )
      },
      authorizeRollbackCurrent: (id, marker, transaction) =>
        rollbackTicket(id, marker, transaction) !== null && (options.rollbackAuthorityCurrent?.() ?? true),
      onTransactionSettled: (id, transaction) => {
        if (rollbackAuthority.get(id)?.transaction !== transaction) return
        writer.release(id)
        rollbackAuthority.delete(id)
        activity.delete(id)
        activeAuthority.delete(id)
      }
    })
    unsubscribe = engine.subscribe(({ id, state, freshlyVerified }) => {
      const manifestIdentity = componentManifestIdentity(byId.get(id) as SpeechPackComponent)
      const progress: SpeechPackProgress =
        state.status === 'downloading'
          ? {
              componentId: id,
              manifestIdentity,
              bytesDone: Math.min(state.bytesDone, state.bytesTotal),
              bytesTotal: state.bytesTotal,
              state: 'downloading'
            }
          : {
              componentId: id,
              manifestIdentity,
              bytesDone: 0,
              bytesTotal: componentBytes(byId.get(id) as SpeechPackComponent),
              state: finiteState(state)
            }
      currentProgress = progress
      const validatedProgress = SpeechPackProgressSchema.parse(progress)
      for (const listener of listeners) listener(validatedProgress)
      if (state.status === 'ready') {
        if (freshlyVerified) repairVerified.add(id)
        else repairVerified.delete(id)
      }
      if (state.status === 'error' || state.status === 'paused') {
        repairVerified.delete(id)
      }
      // Terminal progress can precede awaited rollback/cleanup. The engine settlement callback owns
      // releasing the activity lease so a successor cannot replace its transaction authority.
    })
    return engine
  }

  // Offload (G87): busy while an install, repair or rollback owns the component; reviewed install plans are revoked.
  const evictSpeechComponent = async (id: SpeechPackComponentId): Promise<SpeechPackEvictResult> => {
    if (closing || pendingAdmissions.has(id) || activity.has(id) || rollbackAuthority.has(id))
      return { ok: false, reason: 'busy' }
    authorityRevision += 1
    installPlans.clear()
    repairVerified.delete(id)
    return getEngine().evict(id)
  }

  async function currentPackageContract(): Promise<PackageRuntimeContract> {
    if (packageContractPromise === null) {
      packageContractPromise = (async (): Promise<PackageRuntimeContract> => {
        if (options.packageRuntimeContract) return options.packageRuntimeContract()
        if (!options.packaged) return { status: 'development', profile: 'development', inventory: null }
        return {
          status: 'invalid',
          reason: 'inventory-invalid',
          profile: null,
          inventory: null
        }
      })().catch(
        (): PackageRuntimeContract => ({
          status: 'invalid',
          reason: 'inventory-invalid',
          profile: null,
          inventory: null
        })
      )
    }
    return packageContractPromise
  }

  const action = async (value: unknown): Promise<SpeechPackActionResult> => {
    const parsedRequest = SpeechPackActionRequestSchema.safeParse(value)
    if (!parsedRequest.success) return SpeechPackActionResultSchema.parse({ ok: false, reason: 'invalid-request' })
    const request: SpeechPackActionRequest = parsedRequest.data
    const result = (response: SpeechPackActionResult): SpeechPackActionResult =>
      SpeechPackActionResultSchema.parse(response)
    const component = byId.get(request.componentId)
    if (!component) return result({ ok: false, reason: 'invalid-request' })
    if (componentManifestIdentity(component) !== request.manifestIdentity)
      return result({ ok: false, reason: 'stale-manifest' })
    if (sourceHost(component) === null) return result({ ok: false, reason: 'not-configured' })
    if (request.action === 'disclosure-shown') {
      if (!(await rememberDisclosure())) return result({ ok: false, reason: 'unavailable' })
      return result({ ok: true })
    }
    if (request.action === 'provisioning-off') {
      if (!(await rememberChoice('decline'))) return result({ ok: false, reason: 'unavailable' })
      return result({ ok: true })
    }
    if (request.action === 'provisioning-on') {
      if (!(await rememberChoice('allow'))) return result({ ok: false, reason: 'unavailable' })
      return result({ ok: true })
    }
    if (request.action === 'pause' || request.action === 'cancel') {
      authorityRevision += 1
      pendingAdmissions.delete(component.id)
      if (request.action === 'pause' && component.id === PARAKEET_TDT_V3_INT8.id) {
        if (!(await rememberChoice('pause'))) return result({ ok: false, reason: 'unavailable' })
      }
      if (!engine) return result({ ok: true })
      if (request.action === 'pause') engine.pause(component.id)
      else engine.cancel(component.id)
      return result({ ok: true })
    }
    return result({ ok: false, reason: 'unavailable' })
  }

  const autoBackup = createAutoBackupAdmission({
    component: () => byId.get(AUTO_BACKUP_COMPONENT_ID),
    rootDir: options.rootDir,
    closing: () => closing,
    pendingAdmissions,
    activity,
    activeAuthority,
    rollbackAuthority,
    packageContract: currentPackageContract,
    runtimeReady: async () => (await options.engineRuntimeReady?.('parakeet')) === true,
    hostAllowed: options.hostAllowed ?? (() => false),
    refreshAuthority,
    policyAllows,
    policyIdentity: currentPolicyIdentity,
    selectionIdentity: currentSelectionIdentity,
    captureIdentity: currentCaptureIdentity,
    isCaptureActive,
    getEngine,
    peekEngine: () => engine,
    setProgress: (progress) => (currentProgress = progress),
    setResumeScope: (scope) => (backupResumeScope = scope),
    writer
  })

  const snapshot = createSpeechPackSnapshot({
    options,
    components,
    repairVerified,
    featureEnabled,
    engine: () => engine,
    currentProgress: () => currentProgress,
    currentPackageContract
  })
  const { planPreview, installWithPlan } = createSpeechPackPlanActions({
    options,
    byId,
    installPlans,
    pendingAdmissions,
    activity,
    rollbackAuthority,
    activeAuthority,
    getEngine,
    featureEnabled,
    policyAllows,
    isCaptureActive,
    refreshAuthority,
    currentPolicyIdentity,
    currentSelectionIdentity,
    currentCaptureIdentity,
    currentPackageContract,
    setProgress: (progress) => {
      currentProgress = progress
    },
    isClosing: () => closing,
    authorityRevision: () => authorityRevision,
    writer
  })

  let onlineProbe: () => boolean = () => true
  const saveChoice = async (
    patch: Partial<Pick<ProvisioningChoice, 'disclosureShown' | 'declined' | 'userPaused'>>
  ): Promise<boolean> => {
    try {
      await writeProvisioningChoice(options.rootDir, patch)
      return true
    } catch {
      return false
    }
  }
  const rememberDisclosure = async (): Promise<boolean> => {
    const choice = await readProvisioningChoice(options.rootDir)
    if (choice.disclosureShown || choice.declined || choice.userPaused) return true
    if (!(await saveChoice({ disclosureShown: true }))) return false
    await maybeStartDefaultProvisioning()
    return true
  }
  const rememberChoice = async (choice: 'decline' | 'allow' | 'pause'): Promise<boolean> => {
    if (choice === 'decline') {
      if (!(await saveChoice({ declined: true, userPaused: false }))) return false
      engine?.pause(PARAKEET_TDT_V3_INT8.id)
      return true
    }
    if (choice === 'pause') {
      if (!(await saveChoice({ userPaused: true }))) return false
      engine?.pause(PARAKEET_TDT_V3_INT8.id)
      return true
    }
    if (!(await saveChoice({ declined: false, userPaused: false }))) return false
    await maybeStartDefaultProvisioning()
    return true
  }
  const startDefaultProvisioning = async (ports: { online: () => boolean }): Promise<void> => {
    onlineProbe = ports.online
    await maybeStartDefaultProvisioning()
  }
  const maybeStartDefaultProvisioning = async (): Promise<void> => {
    const component = byId.get(PARAKEET_TDT_V3_INT8.id)
    if (!component || closing || !policyAllows() || isCaptureActive()) return
    const choice = await readProvisioningChoice(options.rootDir)
    if (provisioningAdmissionBlock(choice)) return
    let enoughDisk = true
    try {
      const free = await availableBytesAtPath(await nearestExistingPath(options.rootDir))
      enoughDisk = free >= componentDownloadBytes(component) + DISK_HEADROOM_BYTES
    } catch {
      // Unmeasurable space is not treated as a full disk. The engine repeats the check before it writes.
      enoughDisk = true
    }
    let online = true
    try {
      online = onlineProbe() !== false
    } catch {
      online = true
    }
    const readiness = await resolveSpeechPack(options.rootDir, component).catch(() => null)
    const stored = choice.declined
      ? ({ kind: 'Declined' } as const)
      : choice.userPaused
        ? ({ kind: 'Paused', reason: 'userPaused', offset: 0, bytes: 0, progress: 0 } as const)
        : ({ kind: 'NotStarted' } as const)
    const driven = driveModelProvisioning(stored, {
      verified: readiness?.status === 'ready',
      enoughDisk,
      online,
      disclosureShown: choice.disclosureShown,
      declined: choice.declined,
      userPaused: choice.userPaused
    })
    if (!driven.startDownload) return
    const packageContract = await currentPackageContract()
    const policyIdentity = currentPolicyIdentity()
    const selectionIdentity = currentSelectionIdentity()
    const captureIdentity = currentCaptureIdentity()
    if (!policyIdentity || !selectionIdentity || !captureIdentity || closing || isCaptureActive()) return
    const transaction = Symbol('speech-default-activation')
    writer.claim(component.id, () => {
      activity.add(component.id)
      rollbackAuthority.set(
        component.id,
        Object.freeze({
          transaction,
          rootDir: options.rootDir,
          packageStatus: packageContract.status,
          packageIdentity: packageContract.status === 'verified' ? packageContract.inventory.identity : null,
          selectionIdentity,
          captureIdentity
        })
      )
      activeAuthority.set(component.id, {
        policyIdentity,
        selectionIdentity,
        captureIdentity,
        kind: 'default'
      })
      currentProgress = {
        componentId: component.id,
        manifestIdentity: componentManifestIdentity(component),
        bytesDone: 0,
        bytesTotal: componentDownloadBytes(component),
        state: 'queued'
      }
      getEngine().enqueue([component.id], component.id, transaction)
    })
  }

  return {
    snapshot,
    action,
    startDefaultProvisioning,
    /** Internal (never IPC): admit the lean Parakeet backup transfer. The only caller is auto-backup.ts. */
    admitAutoBackup: autoBackup.admit,
    /** Internal: the engine's current state of the backup component, so the orchestrator can read an error kind. */
    autoBackupEngineState: autoBackup.engineState,
    planPreview,
    installWithPlan,
    evictSpeechComponent,
    subscribe(listener: (progress: SpeechPackProgress) => void): () => void {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    policyChanged(): void {
      const nextIdentity = currentPolicyIdentity()
      const identityChanged = nextIdentity !== observedPolicyIdentity
      observedPolicyIdentity = nextIdentity
      if (!identityChanged && nextIdentity !== null && policyAllows() && featureEnabled()) return
      authorityRevision += 1
      installPlans.clear()
      if (engine) for (const id of activity) interruptTransfer(engine, id, activeAuthority)
      activity.clear()
      activeAuthority.clear()
    },
    selectionChanged(): void {
      const nextEngine = options.selectedEngine()
      const nextIdentity = currentSelectionIdentity()
      if (nextEngine === observedSelection && nextIdentity === observedSelectionIdentity) return
      observedSelection = nextEngine
      observedSelectionIdentity = nextIdentity
      authorityRevision += 1
      installPlans.clear()
      // The lean auto-backup is not tied to the selected engine, so a selection change leaves it running.
      for (const id of selectionBoundIds(activity, activeAuthority)) {
        engine?.cancel(id)
        activity.delete(id)
        activeAuthority.delete(id)
      }
    },
    captureActivityChanged(active: boolean): void {
      if (captureActive !== active) {
        authorityRevision += 1
        // Keep the bounded, single-use record so capture-revoked consent reports stale-plan; an
        // unknown, consumed or TTL-expired plan still reports plan-expired in installWithPlan.
      }
      captureActive = active
      if (!active) return
      for (const id of activity) engine?.pause(id)
    },
    async shutdown(): Promise<void> {
      closing = true
      authorityRevision += 1
      installPlans.clear()
      pendingAdmissions.clear()
      if (engine) for (const component of components) interruptTransfer(engine, component.id, activeAuthority)
      activity.clear()
      activeAuthority.clear()
      if (engine) {
        let timeout: ReturnType<typeof setTimeout> | undefined
        await Promise.race([
          engine.whenIdle().catch(() => undefined),
          new Promise<void>((resolve) => {
            timeout = setTimeout(resolve, options.shutdownTimeoutMs ?? 10_000)
          })
        ])
        clearTimeout(timeout)
      }
      rollbackAuthority.clear()
      unsubscribe?.()
      unsubscribe = null
      listeners.clear()
    },
    /** Test seam: verifies status stays cold and no engine exists before explicit action. */
    hasEngine(): boolean {
      return engine !== null
    },
    noteDisclosureShown: rememberDisclosure,
    setProvisioningChoice: rememberChoice
  }
}

export type SpeechPackService = ReturnType<typeof createSpeechPackService>
export type {
  SpeechPackActionRequest,
  SpeechPackActionResult,
  SpeechPackComponentSnapshot,
  SpeechPackInstallWithPlanRequest,
  SpeechPackInstallWithPlanResult,
  SpeechPackPlanPreviewRequest,
  SpeechPackPlanPreviewResult,
  SpeechPackProgress,
  SpeechPackSnapshot
} from '@shared/speech-pack'
