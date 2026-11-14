import { z } from 'zod'
import type { SpeechPackProgress } from '@shared/speech-pack'
import type { SpeechPackEngine, SpeechPackState } from './engine'
import {
  PARAKEET_TDT_V3_INT8,
  componentDownloadBytes,
  type SpeechPackComponent,
  type SpeechPackComponentId
} from './manifest'
import type { PackageRuntimeContract } from './package-contract'
import { componentManifestIdentity, resolveSpeechPack } from './resolver'
import type { ActiveTransferAuthority, RollbackAuthority } from './service-authority'
import { sourceHost } from './service-helpers'

/**
 * The one internal, non-IPC admission of the lean Parakeet backup (LS-2). It is hard-wired to the Parakeet component,
 * the manifest identity the compiled manifest carries, the pinned source host and a verified lean package, so it
 * cannot become a general install path. The reviewed plan/install path (`planPreview`, `installWithPlan`) stays closed
 * on lean exactly as before. The only caller is `auto-backup.ts`, wired in `speech-pack-bootstrap.ts`.
 */
export const AUTO_BACKUP_COMPONENT_ID = PARAKEET_TDT_V3_INT8.id
export const AUTO_BACKUP_HOST = 'huggingface.co'

const AutoBackupAdmitRequestSchema = z
  .object({
    componentId: z.string().min(1).max(128),
    manifestIdentity: z.string().min(1).max(256),
    /** The persisted backup scope, so a partial this backup wrote in an earlier launch resumes. */
    resumeScope: z.string().min(1).max(128)
  })
  .strict()

export type AutoBackupAdmitRequest = z.infer<typeof AutoBackupAdmitRequestSchema>
export type AutoBackupRefusal =
  | 'invalid-request'
  | 'not-parakeet'
  | 'stale-manifest'
  | 'not-lean'
  | 'runtime-not-ready'
  | 'policy-blocked'
  | 'egress-blocked'
  | 'capture-active'
  | 'busy'
  | 'closing'
  | 'already-ready'
export type AutoBackupAdmitResult = { ok: true } | { ok: false; reason: AutoBackupRefusal }

/** Ids a selection change must stop: everything except the auto-backup, which is not tied to the selected engine. */
export function selectionBoundIds(
  activity: ReadonlySet<SpeechPackComponentId>,
  authority: ReadonlyMap<SpeechPackComponentId, ActiveTransferAuthority>
): SpeechPackComponentId[] {
  return [...activity].filter((id) => authority.get(id)?.kind !== 'auto-backup')
}

/** Stops a transfer. The auto-backup is paused, so its partial bytes survive a quit. A policy block or turning the backup off
 * then cancels it (auto-backup discards the partial), and the engine turns that pending pause into a cancel. */
export function interruptTransfer(
  engine: SpeechPackEngine,
  id: SpeechPackComponentId,
  authority: ReadonlyMap<SpeechPackComponentId, ActiveTransferAuthority>
): void {
  if (authority.get(id)?.kind === 'auto-backup') engine.pause(id)
  else engine.cancel(id)
}

export interface AutoBackupAdmissionContext {
  component: () => SpeechPackComponent | undefined
  rootDir: string
  closing: () => boolean
  /** Releases the lease of a transaction the engine declined; the service's own settlement. */
  settleTransaction: (id: SpeechPackComponentId, transaction: symbol) => void
  pendingAdmissions: ReadonlyMap<SpeechPackComponentId, symbol>
  activity: Set<SpeechPackComponentId>
  activeAuthority: Map<SpeechPackComponentId, ActiveTransferAuthority>
  rollbackAuthority: Map<SpeechPackComponentId, RollbackAuthority>
  packageContract: () => Promise<PackageRuntimeContract>
  runtimeReady: () => boolean | Promise<boolean>
  hostAllowed: (host: string) => boolean
  refreshAuthority: () => Promise<boolean>
  policyAllows: () => boolean
  policyIdentity: () => string | null
  selectionIdentity: () => string | null
  captureIdentity: () => string | null
  isCaptureActive: () => boolean
  getEngine: () => SpeechPackEngine
  peekEngine: () => SpeechPackEngine | null
  setProgress: (progress: SpeechPackProgress) => void
  setResumeScope: (scope: string) => void
}

export function createAutoBackupAdmission(ctx: AutoBackupAdmissionContext): {
  admit: (value: unknown) => Promise<AutoBackupAdmitResult>
  engineState: () => SpeechPackState
} {
  const busy = (): boolean =>
    ctx.pendingAdmissions.has(AUTO_BACKUP_COMPONENT_ID) ||
    ctx.activity.has(AUTO_BACKUP_COMPONENT_ID) ||
    ctx.rollbackAuthority.has(AUTO_BACKUP_COMPONENT_ID)
  const refuse = (reason: AutoBackupRefusal): AutoBackupAdmitResult => ({ ok: false, reason })

  const admit = async (value: unknown): Promise<AutoBackupAdmitResult> => {
    const parsed = AutoBackupAdmitRequestSchema.safeParse(value)
    if (!parsed.success) return refuse('invalid-request')
    const request = parsed.data
    const component = ctx.component()
    if (request.componentId !== AUTO_BACKUP_COMPONENT_ID || !component) return refuse('not-parakeet')
    const manifestIdentity = componentManifestIdentity(component)
    const host = sourceHost(component)
    if (request.manifestIdentity !== manifestIdentity || host !== AUTO_BACKUP_HOST) return refuse('stale-manifest')
    if (ctx.closing()) return refuse('closing')
    // Bind identities before the first asynchronous boundary; a change across any await revokes the admission.
    const policyIdentity = ctx.policyIdentity()
    const selectionIdentity = ctx.selectionIdentity()
    const captureIdentity = ctx.captureIdentity()
    const packageContract = await ctx.packageContract()
    if (packageContract.status !== 'verified' || packageContract.profile !== 'lean') return refuse('not-lean')
    if (!(await ctx.runtimeReady())) return refuse('runtime-not-ready')
    if (!ctx.policyAllows() || policyIdentity === null || !(await ctx.refreshAuthority()))
      return refuse('policy-blocked')
    if (!ctx.hostAllowed(host)) return refuse('egress-blocked')
    if (ctx.isCaptureActive() || captureIdentity === null) return refuse('capture-active')
    if ((await resolveSpeechPack(ctx.rootDir, component)).status === 'ready') return refuse('already-ready')
    if (ctx.closing()) return refuse('closing')
    if (!ctx.policyAllows() || ctx.policyIdentity() !== policyIdentity || selectionIdentity === null)
      return refuse('policy-blocked')
    if (ctx.isCaptureActive() || ctx.captureIdentity() !== captureIdentity) return refuse('capture-active')
    if (busy()) return refuse('busy')

    const id = component.id
    const transaction = Symbol('speech-backup-activation')
    ctx.setResumeScope(request.resumeScope)
    ctx.activity.add(id)
    ctx.rollbackAuthority.set(
      id,
      Object.freeze({
        transaction,
        rootDir: ctx.rootDir,
        packageStatus: packageContract.status,
        packageIdentity: packageContract.inventory.identity,
        selectionIdentity,
        captureIdentity
      })
    )
    ctx.activeAuthority.set(id, { policyIdentity, selectionIdentity, captureIdentity, kind: 'auto-backup' })
    const engine = ctx.getEngine()
    const before = engine.getState(id)
    engine.enqueue([id], id, transaction)
    if (engine.getState(id) === before) {
      // Declined (ready in memory, moving, or being evicted): no job will settle this lease, so release it now.
      // The orchestrator retries a busy answer in 5 s, which covers the evict window.
      ctx.settleTransaction(id, transaction)
      return refuse('busy')
    }
    ctx.setProgress({
      componentId: id,
      manifestIdentity,
      bytesDone: 0,
      bytesTotal: componentDownloadBytes(component),
      state: 'queued'
    })
    return { ok: true }
  }

  return {
    admit,
    engineState: () => ctx.peekEngine()?.getState(AUTO_BACKUP_COMPONENT_ID) ?? { status: 'not-installed' }
  }
}
