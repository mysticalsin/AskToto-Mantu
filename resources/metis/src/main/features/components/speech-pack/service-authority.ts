import type { SpeechPackComponentId } from './manifest'
import type { PackageRuntimeContract } from './package-contract'
import { selectedId } from './service-helpers'

/** Identities bound when a transfer was admitted; every later check must still see the same ones. */
export interface ActiveTransferAuthority {
  policyIdentity: string
  selectionIdentity: string
  captureIdentity: string
  /**
   * 'auto-backup' (LS-2): the lean Parakeet backup, admitted by `admitAutoBackup` rather than a reviewed plan. It is not
   * tied to the engine the user selects, but policy identity, capture identity and capture inactivity still bind it.
   */
  kind?: 'explicit' | 'auto-backup' | 'default'
}

/** The restoration-only ticket an activation transaction holds until its rollback path has settled. */
export interface RollbackAuthority {
  transaction: symbol
  rootDir: string
  packageStatus: PackageRuntimeContract['status']
  packageIdentity: string | null
  selectionIdentity: string
  captureIdentity: string
}

/** Live readers the service exposes to the authorization predicates (kept out of service.ts for the file-size cap). */
export interface TransferAuthorityProbe {
  activeAuthority: ReadonlyMap<SpeechPackComponentId, ActiveTransferAuthority>
  activity: ReadonlySet<SpeechPackComponentId>
  policyAllows: () => boolean
  currentPolicyIdentity: () => string | null
  isCaptureActive: () => boolean
  currentCaptureIdentity: () => string | null
  selectedEngine: () => 'whisper' | 'parakeet' | 'apple'
  currentSelectionIdentity: () => string | null
}

/** True while the admitted transfer or activation of `id` still holds under the current policy, capture and selection. */
export function transferStillAuthorized(probe: TransferAuthorityProbe, id: SpeechPackComponentId): boolean {
  const authority = probe.activeAuthority.get(id)
  return Boolean(
    authority &&
      probe.activity.has(id) &&
      probe.policyAllows() &&
      probe.currentPolicyIdentity() === authority.policyIdentity &&
      !probe.isCaptureActive() &&
      probe.currentCaptureIdentity() === authority.captureIdentity &&
      (authority.kind === 'auto-backup' ||
        authority.kind === 'default' ||
        (selectedId(probe.selectedEngine()) === id && probe.currentSelectionIdentity() === authority.selectionIdentity))
  )
}
