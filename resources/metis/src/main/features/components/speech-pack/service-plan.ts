/**
 * service-plan.ts: reviewed install preview and one-shot plan execution.
 * Moved unchanged from service.ts. Closing and authority revision are read on each check.
 */
import { randomUUID } from 'node:crypto'
import {
  SpeechPackActionResultSchema,
  SpeechPackInstallWithPlanRequestSchema,
  SpeechPackPlanPreviewRequestSchema,
  SpeechPackPlanPreviewResultSchema,
  type SpeechPackActionResult,
  type SpeechPackInstallWithPlanRequest,
  type SpeechPackPlanPreviewResult,
  type SpeechPackProgress
} from '@shared/speech-pack'
import type { SpeechPackEngine } from './engine'
import type { SingleTransferWriter } from './model-provisioning'
import {
  componentBytes,
  componentDownloadBytes,
  type SpeechPackComponent,
  type SpeechPackComponentId
} from './manifest'
import { selectedId, sourceHost } from './service-helpers'
import type { ActiveTransferAuthority, RollbackAuthority } from './service-authority'
import { componentManifestIdentity, resolveSpeechPack } from './resolver'
import type { PackageRuntimeContract } from './package-contract'
import type { SpeechPackServiceOptions } from './service-options'

export interface InstallPlanRecord {
  plan: Extract<SpeechPackPlanPreviewResult, { ok: true }>['plan']
  authorityRevision: number
  selectedEngine: 'whisper' | 'parakeet' | 'apple'
  packageStatus: PackageRuntimeContract['status']
  packageIdentity: string | null
  policyIdentity: string
  selectionIdentity: string
  captureIdentity: string
  expiresAt: number
}

const INSTALL_PLAN_TTL_MS = 10 * 60 * 1000

export interface SpeechPackPlanHost {
  options: SpeechPackServiceOptions
  byId: Map<SpeechPackComponentId, SpeechPackComponent>
  installPlans: Map<string, InstallPlanRecord>
  pendingAdmissions: Map<SpeechPackComponentId, symbol>
  activity: Set<SpeechPackComponentId>
  rollbackAuthority: Map<SpeechPackComponentId, RollbackAuthority>
  activeAuthority: Map<SpeechPackComponentId, ActiveTransferAuthority>
  getEngine: () => SpeechPackEngine
  featureEnabled: () => boolean
  policyAllows: () => boolean
  isCaptureActive: () => boolean
  refreshAuthority: () => Promise<boolean>
  currentPolicyIdentity: () => string | null
  currentSelectionIdentity: () => string | null
  currentCaptureIdentity: () => string | null
  currentPackageContract: () => Promise<PackageRuntimeContract>
  setProgress: (progress: SpeechPackProgress) => void
  isClosing: () => boolean
  authorityRevision: () => number
  writer: SingleTransferWriter
}

export function createSpeechPackPlanActions(host: SpeechPackPlanHost) {
  const options = host.options
  const byId = host.byId
  const installPlans = host.installPlans
  const pendingAdmissions = host.pendingAdmissions
  const activity = host.activity
  const rollbackAuthority = host.rollbackAuthority
  const activeAuthority = host.activeAuthority
  const getEngine = host.getEngine
  const featureEnabled = host.featureEnabled
  const policyAllows = host.policyAllows
  const isCaptureActive = host.isCaptureActive
  const refreshAuthority = host.refreshAuthority
  const currentPolicyIdentity = host.currentPolicyIdentity
  const currentSelectionIdentity = host.currentSelectionIdentity
  const currentCaptureIdentity = host.currentCaptureIdentity
  const currentPackageContract = host.currentPackageContract
  const setProgress = host.setProgress
  const isClosing = host.isClosing
  const authorityRevision = host.authorityRevision
  const writer = host.writer

  const planPreview = async (value: unknown): Promise<SpeechPackPlanPreviewResult> => {
    const parsed = SpeechPackPlanPreviewRequestSchema.safeParse(value)
    if (!parsed.success) return SpeechPackPlanPreviewResultSchema.parse({ ok: false, reason: 'invalid-request' })
    const request = parsed.data
    const component = byId.get(request.componentId)
    if (!component) return SpeechPackPlanPreviewResultSchema.parse({ ok: false, reason: 'invalid-request' })
    if (componentManifestIdentity(component) !== request.manifestIdentity)
      return SpeechPackPlanPreviewResultSchema.parse({ ok: false, reason: 'stale-manifest' })
    if (sourceHost(component) === null)
      return SpeechPackPlanPreviewResultSchema.parse({ ok: false, reason: 'not-configured' })
    if (isClosing()) return SpeechPackPlanPreviewResultSchema.parse({ ok: false, reason: 'busy' })
    // Bind the request before the first asynchronous boundary. A cancellation or an identity change
    // during the trust refresh must invalidate this request, not become its new starting authority.
    const revision = authorityRevision()
    const selectedEngine = options.selectedEngine()
    const policyIdentity = currentPolicyIdentity()
    const selectionIdentity = currentSelectionIdentity()
    const captureIdentity = currentCaptureIdentity()
    const requestIsCurrent = (): boolean =>
      revision === authorityRevision() &&
      !isClosing() &&
      options.selectedEngine() === selectedEngine &&
      currentPolicyIdentity() === policyIdentity &&
      currentSelectionIdentity() === selectionIdentity &&
      currentCaptureIdentity() === captureIdentity
    const refreshed = await refreshAuthority()
    if (!requestIsCurrent()) {
      return SpeechPackPlanPreviewResultSchema.parse({ ok: false, reason: 'stale-plan' })
    }
    if (!refreshed) return SpeechPackPlanPreviewResultSchema.parse({ ok: false, reason: 'policy-blocked' })
    if (!featureEnabled()) return SpeechPackPlanPreviewResultSchema.parse({ ok: false, reason: 'disabled' })
    if (selectedId(selectedEngine) !== component.id) {
      return SpeechPackPlanPreviewResultSchema.parse({ ok: false, reason: 'not-selected' })
    }
    if (!policyAllows()) return SpeechPackPlanPreviewResultSchema.parse({ ok: false, reason: 'policy-blocked' })
    if (policyIdentity === null) return SpeechPackPlanPreviewResultSchema.parse({ ok: false, reason: 'policy-blocked' })
    if (isCaptureActive()) return SpeechPackPlanPreviewResultSchema.parse({ ok: false, reason: 'busy' })
    if (selectionIdentity === null || captureIdentity === null)
      return SpeechPackPlanPreviewResultSchema.parse({ ok: false, reason: 'stale-plan' })
    const packageContract = await currentPackageContract()
    if (!requestIsCurrent() || !featureEnabled()) {
      return SpeechPackPlanPreviewResultSchema.parse({ ok: false, reason: 'stale-plan' })
    }
    if (packageContract.status === 'invalid') {
      return SpeechPackPlanPreviewResultSchema.parse({ ok: false, reason: 'profile-invalid' })
    }
    if (packageContract.status === 'verified' && packageContract.profile === 'lean') {
      // A model pack by itself cannot make an engine usable; its reviewed runtime artifact is unavailable.
      return SpeechPackPlanPreviewResultSchema.parse({ ok: false, reason: 'not-configured' })
    }
    if (!policyAllows() || currentPolicyIdentity() !== policyIdentity)
      return SpeechPackPlanPreviewResultSchema.parse({ ok: false, reason: 'policy-blocked' })
    if (isCaptureActive() || currentCaptureIdentity() !== captureIdentity)
      return SpeechPackPlanPreviewResultSchema.parse({ ok: false, reason: 'busy' })
    const readiness = await resolveSpeechPack(options.rootDir, component)
    if (
      revision !== authorityRevision() ||
      isClosing() ||
      !featureEnabled() ||
      selectedId(options.selectedEngine()) !== component.id ||
      currentSelectionIdentity() !== selectionIdentity ||
      currentCaptureIdentity() !== captureIdentity
    ) {
      return SpeechPackPlanPreviewResultSchema.parse({ ok: false, reason: 'stale-plan' })
    }
    if (!policyAllows() || currentPolicyIdentity() !== policyIdentity)
      return SpeechPackPlanPreviewResultSchema.parse({ ok: false, reason: 'policy-blocked' })
    if (isCaptureActive() || currentCaptureIdentity() !== captureIdentity)
      return SpeechPackPlanPreviewResultSchema.parse({ ok: false, reason: 'busy' })
    if (request.action === 'install' && readiness.status === 'ready') {
      return SpeechPackPlanPreviewResultSchema.parse({ ok: false, reason: 'unavailable' })
    }
    const planId = randomUUID()
    const profile = packageContract.profile
    const profileIdentity = packageContract.status === 'verified' ? packageContract.inventory.identity : null
    const bytes = componentBytes(component)
    const plan = SpeechPackPlanPreviewResultSchema.parse({
      ok: true,
      plan: {
        planId,
        action: request.action,
        feature: 'asr',
        selectedComponent: component.id,
        missingComponents: [
          {
            componentId: component.id,
            manifestIdentity: request.manifestIdentity,
            downloadBytes: componentDownloadBytes(component),
            storageBytes: bytes,
            // A runtime transfer plan cannot be shown until the artifact's license has been reviewed.
            license: null,
            sourceHost: sourceHost(component)
          }
        ],
        totalDownloadBytes: componentDownloadBytes(component),
        totalStorageBytes: bytes,
        profile,
        profileIdentity
      }
    })
    const parsedPlan = (plan as Extract<SpeechPackPlanPreviewResult, { ok: true }>).plan
    installPlans.set(planId, {
      plan: parsedPlan,
      authorityRevision: authorityRevision(),
      selectedEngine,
      packageStatus: packageContract.status,
      packageIdentity: profileIdentity,
      policyIdentity,
      selectionIdentity,
      captureIdentity,
      expiresAt: Date.now() + INSTALL_PLAN_TTL_MS
    })
    for (const [id, item] of installPlans) if (item.expiresAt <= Date.now()) installPlans.delete(id)
    while (installPlans.size > 32) installPlans.delete(installPlans.keys().next().value as string)
    return plan
  }

  const installWithPlan = async (value: SpeechPackInstallWithPlanRequest): Promise<SpeechPackActionResult> => {
    const parsed = SpeechPackInstallWithPlanRequestSchema.safeParse(value)
    if (!parsed.success) return SpeechPackActionResultSchema.parse({ ok: false, reason: 'invalid-request' })
    const request: SpeechPackInstallWithPlanRequest = parsed.data
    const record = installPlans.get(request.planId)
    // Plans are single-use even if a later authorization check denies execution.
    installPlans.delete(request.planId)
    if (!record || record.expiresAt <= Date.now())
      return SpeechPackActionResultSchema.parse({ ok: false, reason: 'plan-expired' })
    if (!(await refreshAuthority())) return SpeechPackActionResultSchema.parse({ ok: false, reason: 'policy-blocked' })
    if (record.authorityRevision !== authorityRevision() || request.action !== record.plan.action)
      return SpeechPackActionResultSchema.parse({ ok: false, reason: 'stale-plan' })
    if (isClosing() || !featureEnabled()) return SpeechPackActionResultSchema.parse({ ok: false, reason: 'disabled' })
    const component = byId.get(record.plan.selectedComponent)
    if (!component || componentManifestIdentity(component) !== record.plan.missingComponents[0]?.manifestIdentity)
      return SpeechPackActionResultSchema.parse({ ok: false, reason: 'stale-manifest' })
    if (sourceHost(component) === null)
      return SpeechPackActionResultSchema.parse({ ok: false, reason: 'not-configured' })
    if (selectedId(options.selectedEngine()) !== component.id || options.selectedEngine() !== record.selectedEngine)
      return SpeechPackActionResultSchema.parse({ ok: false, reason: 'not-selected' })
    if (!policyAllows() || currentPolicyIdentity() !== record.policyIdentity)
      return SpeechPackActionResultSchema.parse({ ok: false, reason: 'policy-blocked' })
    if (
      isCaptureActive() ||
      currentCaptureIdentity() !== record.captureIdentity ||
      currentSelectionIdentity() !== record.selectionIdentity
    )
      return SpeechPackActionResultSchema.parse({ ok: false, reason: 'busy' })
    const packageContract = await currentPackageContract()
    if (isClosing() || !featureEnabled()) return SpeechPackActionResultSchema.parse({ ok: false, reason: 'disabled' })
    if (packageContract.status === 'invalid' || packageContract.status !== record.packageStatus) {
      return SpeechPackActionResultSchema.parse({ ok: false, reason: 'profile-invalid' })
    }
    const profileIdentity = packageContract.status === 'verified' ? packageContract.inventory.identity : null
    if (
      packageContract.profile !== record.plan.profile ||
      profileIdentity !== record.plan.profileIdentity ||
      (packageContract.status === 'verified' && packageContract.profile === 'lean')
    ) {
      return SpeechPackActionResultSchema.parse({ ok: false, reason: 'stale-plan' })
    }
    if (
      selectedId(options.selectedEngine()) !== component.id ||
      record.authorityRevision !== authorityRevision() ||
      currentSelectionIdentity() !== record.selectionIdentity ||
      currentCaptureIdentity() !== record.captureIdentity
    ) {
      return SpeechPackActionResultSchema.parse({ ok: false, reason: 'stale-plan' })
    }
    if (!policyAllows() || currentPolicyIdentity() !== record.policyIdentity)
      return SpeechPackActionResultSchema.parse({ ok: false, reason: 'policy-blocked' })
    if (
      isCaptureActive() ||
      currentCaptureIdentity() !== record.captureIdentity ||
      currentSelectionIdentity() !== record.selectionIdentity
    )
      return SpeechPackActionResultSchema.parse({ ok: false, reason: 'busy' })
    // Consent expires if the model state changes before transfer admission.
    const readiness = await resolveSpeechPack(options.rootDir, component)
    if (isClosing() || !featureEnabled()) return SpeechPackActionResultSchema.parse({ ok: false, reason: 'disabled' })
    if (
      record.authorityRevision !== authorityRevision() ||
      selectedId(options.selectedEngine()) !== component.id ||
      currentSelectionIdentity() !== record.selectionIdentity ||
      currentCaptureIdentity() !== record.captureIdentity
    )
      return SpeechPackActionResultSchema.parse({ ok: false, reason: 'stale-plan' })
    if (!policyAllows() || currentPolicyIdentity() !== record.policyIdentity)
      return SpeechPackActionResultSchema.parse({ ok: false, reason: 'policy-blocked' })
    if (isCaptureActive()) return SpeechPackActionResultSchema.parse({ ok: false, reason: 'busy' })
    if (request.action === 'install' && readiness.status === 'ready')
      return SpeechPackActionResultSchema.parse({ ok: false, reason: 'stale-plan' })
    if (pendingAdmissions.has(component.id) || activity.has(component.id) || rollbackAuthority.has(component.id)) {
      return SpeechPackActionResultSchema.parse({ ok: false, reason: 'busy' })
    }
    if (!(await refreshAuthority())) return SpeechPackActionResultSchema.parse({ ok: false, reason: 'policy-blocked' })
    if (
      record.authorityRevision !== authorityRevision() ||
      selectedId(options.selectedEngine()) !== component.id ||
      currentPolicyIdentity() !== record.policyIdentity ||
      currentSelectionIdentity() !== record.selectionIdentity ||
      currentCaptureIdentity() !== record.captureIdentity ||
      isCaptureActive()
    )
      return SpeechPackActionResultSchema.parse({ ok: false, reason: 'stale-plan' })
    if (pendingAdmissions.has(component.id) || activity.has(component.id) || rollbackAuthority.has(component.id))
      return SpeechPackActionResultSchema.parse({ ok: false, reason: 'busy' })
    const instance = getEngine()
    const state = instance.getState(component.id)
    if (
      state.status === 'queued' ||
      state.status === 'downloading' ||
      state.status === 'verifying' ||
      state.status === 'self-testing'
    ) {
      return SpeechPackActionResultSchema.parse({ ok: false, reason: 'busy' })
    }
    const transaction = Symbol('speech-pack-activation')
    const started = writer.claim(component.id, () => {
      activity.add(component.id)
      const rollbackTicket = Object.freeze({
        transaction,
        rootDir: options.rootDir,
        packageStatus: record.packageStatus,
        packageIdentity: record.packageIdentity,
        selectionIdentity: record.selectionIdentity,
        captureIdentity: record.captureIdentity
      })
      rollbackAuthority.set(component.id, rollbackTicket)
      activeAuthority.set(component.id, {
        policyIdentity: record.policyIdentity,
        selectionIdentity: record.selectionIdentity,
        captureIdentity: record.captureIdentity
      })
      setProgress({
        componentId: component.id,
        manifestIdentity: record.plan.missingComponents[0].manifestIdentity,
        bytesDone: 0,
        bytesTotal: componentDownloadBytes(component),
        state: 'queued'
      })
      if (request.action === 'repair') instance.repair(component.id, transaction)
      else instance.enqueue([component.id], component.id, transaction)
    })
    if (!started) return SpeechPackActionResultSchema.parse({ ok: false, reason: 'busy' })
    return SpeechPackActionResultSchema.parse({ ok: true })
  }
  return { planPreview, installWithPlan }
}
