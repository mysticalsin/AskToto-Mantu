import type { HelperVerdict } from '@shared/update-lifecycle'
import { showQuietNotification } from '../quiet-output'
import { setHelperTrust } from './helper-quarantine'
import { reconcileBootReceipt, type UpdateEvent } from './update-lifecycle'
import { clearInstallReceipt, readInstallReceipt } from './update-receipt'

/** The guided-reinstall link for the previous version (G86 rollback): a tag page on the public release feed. */
const RELEASES_TAG_BASE = 'https://github.com/mysticalsin/Metis-Releases/releases/tag/'

export interface ReconcileDeps {
  userDataDir(): string
  currentVersion: string
  reverify(): Promise<HelperVerdict[]>
}

/**
 * Boot after an install. A receipt whose "from" is the running version means the installer did not replace the
 * app (the prior app is intact). "to" means it did: re-verify native helpers, and quarantine them on any failure.
 */
export async function runBootReconcile(deps: ReconcileDeps, dispatch: (event: UpdateEvent) => void): Promise<void> {
  const dir = deps.userDataDir()
  // Synchronous, before the first await: helpers are held back until the receipt says whether an update just
  // installed. Released again below the moment we know nothing needs re-checking.
  setHelperTrust('pending')
  const receipt = await readInstallReceipt(dir)
  const outcome = reconcileBootReceipt(receipt, deps.currentVersion)
  if (!receipt || outcome !== 'post-verify') {
    setHelperTrust('trusted')
    if (receipt && outcome !== 'none') {
      dispatch({ type: 'boot', outcome, fromVersion: receipt.fromVersion, toVersion: receipt.toVersion })
      await clearInstallReceipt(dir)
      // The next feed check replaces this phase and the receipt is gone, so this notice is the one time it is told.
      if (outcome === 'install-failed') {
        showQuietNotification({
          title: 'Métis was not updated',
          body: `Version ${receipt.fromVersion} is running. The update to ${receipt.toVersion} is not installed.`,
          systemNotice: true
        })
      }
    }
    return
  }
  dispatch({ type: 'boot', outcome, fromVersion: receipt.fromVersion, toVersion: receipt.toVersion })
  let helpers: HelperVerdict[]
  try {
    helpers = await deps.reverify()
  } catch {
    helpers = [{ id: 'reverify', result: 'fail', reason: 'error' }]
  }
  const ok = !helpers.some((h) => h.result === 'fail')
  setHelperTrust(ok ? 'trusted' : 'quarantined')
  dispatch({
    type: 'helpers',
    ok,
    helpers,
    ...(ok ? {} : { rollbackUrl: `${RELEASES_TAG_BASE}v${receipt.fromVersion}` })
  })
  if (ok) {
    await clearInstallReceipt(dir)
    return
  }
  showQuietNotification({
    title: 'Métis needs a closer look',
    body: 'Helper check failed after update. Open Settings to reinstall the previous version.',
    systemNotice: true
  })
}
