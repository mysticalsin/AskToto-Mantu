import type { HelperVerdict } from '@shared/update-lifecycle'
import { scheduleTimeout } from '../infra/scheduler/timers'
import { showQuietNotification } from '../quiet-output'
import { setHelperTrust } from './helper-quarantine'
import { reconcileBootReceipt, type InstallReceipt, type UpdateEvent } from './update-lifecycle'
import { clearInstallReceipt, readInstallReceipt, writeInstallReceipt } from './update-receipt'

/** The guided-reinstall link for the previous version (G86 rollback): a tag page on the public release feed. */
const RELEASES_TAG_BASE = 'https://github.com/mysticalsin/Metis-Releases/releases/tag/'

export interface ReconcileDeps {
  userDataDir(): string
  currentVersion: string
  reverify(): Promise<HelperVerdict[]>
}

/** The version a quarantined install rolls back to; every receipt written meanwhile has to remember it. */
let quarantinedFrom: string | undefined

export function resetQuarantineForTests(): void {
  quarantinedFrom = undefined
}

export const newReceipt = (from: string, to: string, started: boolean): InstallReceipt => ({
  schema: 1,
  fromVersion: from,
  toVersion: to,
  at: Date.now(),
  started,
  ...(quarantinedFrom ? { quarantinedFrom } : {})
})

/** The install did not start. A quarantine lives in the receipt, so then it is rewritten instead of removed. */
export async function dropInstallReceipt(dir: string, from: string, to: string): Promise<void> {
  if (!quarantinedFrom) return clearInstallReceipt(dir)
  await writeInstallReceipt(dir, newReceipt(from, to, false)).catch(() => {
    /* the receipt already there carries the quarantine too */
  })
}

const BOOT_WAIT_MS = 30_000

/** Settles with the boot check, or after 30 s: a disk read that hangs must not stop update checks. */
export function bootGate(run: Promise<unknown>): Promise<void> {
  return new Promise<void>((resolve) => {
    const cancel = scheduleTimeout(resolve, BOOT_WAIT_MS)
    const done = (): void => {
      cancel()
      resolve()
    }
    void run.then(done, done)
  })
}

/** A notice is never worth failing the boot result for. */
function notify(title: string, body: string): void {
  try {
    showQuietNotification({ title, body, systemNotice: true })
  } catch {
    /* no notification centre */
  }
}

/** Told only when the installer was started: a download that only got staged is simply offered again. */
function tellNotInstalled(receipt: InstallReceipt): void {
  if (!receipt.started) return
  notify(
    'Métis was not updated',
    `Version ${receipt.fromVersion} is running. The update to ${receipt.toVersion} is not installed.`
  )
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
  let receipt = await readInstallReceipt(dir)
  // A fix staged over a quarantined version that never installed: that version still has to pass its check.
  if (receipt?.quarantinedFrom && receipt.fromVersion === deps.currentVersion) {
    tellNotInstalled(receipt)
    const { quarantinedFrom, fromVersion, at } = receipt
    receipt = { schema: 1, fromVersion: quarantinedFrom, toVersion: fromVersion, at }
  }
  const outcome = reconcileBootReceipt(receipt, deps.currentVersion)
  if (!receipt || outcome !== 'post-verify') {
    setHelperTrust('trusted')
    if (receipt && outcome !== 'none') {
      dispatch({ type: 'boot', outcome, fromVersion: receipt.fromVersion, toVersion: receipt.toVersion })
      await clearInstallReceipt(dir)
      // The next feed check replaces this phase and the receipt is gone, so this is the one time it is told.
      if (outcome === 'install-failed') tellNotInstalled(receipt)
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
  if (ok) {
    dispatch({ type: 'helpers', ok, helpers })
    await clearInstallReceipt(dir)
    return
  }
  const rollbackTo = receipt.quarantinedFrom ?? receipt.fromVersion
  quarantinedFrom = rollbackTo
  // Kept, so the next boot checks again. Unmarked as started: going back with the link is not a failed update.
  // Written before the state lets a new download in, so it cannot overwrite that download's receipt.
  await writeInstallReceipt(dir, {
    schema: 1,
    fromVersion: rollbackTo,
    toVersion: receipt.toVersion,
    at: receipt.at,
    started: false
  }).catch(() => {
    /* the receipt on disk still names both versions */
  })
  dispatch({ type: 'helpers', ok, helpers, rollbackUrl: `${RELEASES_TAG_BASE}v${rollbackTo}` })
  notify(
    'Métis needs a closer look',
    'Helper check failed after update. Open Settings to reinstall the previous version.'
  )
}
