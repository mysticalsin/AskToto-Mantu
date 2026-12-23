import {
  UPDATE_ASK_IT_COPY,
  UPDATE_QUARANTINE_COPY,
  UPDATE_STORE_COPY,
  type HelperVerdict,
  type UpdateLifecycleState
} from '@shared/update-lifecycle'
import { scheduleTimeout } from '../infra/scheduler/timers'
import { showQuietNotification } from '../quiet-output'
import { setHelperTrust } from './helper-quarantine'
import { reconcileBootReceipt, type InstallReceipt, type UpdateEvent } from './update-lifecycle'
import {
  clearInstallReceipt,
  readFailedVersion,
  readInstallReceipt,
  writeFailedVersion,
  writeInstallReceipt
} from './update-receipt'

/** The guided-reinstall link for the previous version (G86 rollback): a tag page on the public release feed. */
const RELEASES_TAG_BASE = 'https://github.com/mysticalsin/Metis-Releases/releases/tag/'

/** Why this install may not take the public feed (updater.ts `blockedUpdateChannel`), or null. */
type BlockedChannel = 'store' | 'policy' | null

export interface ReconcileDeps {
  userDataDir(): string
  currentVersion: string
  reverify(): Promise<HelperVerdict[]>
}

/** The version a quarantined install rolls back to; every receipt written meanwhile has to remember it. */
let quarantinedFrom: string | undefined

/** The version whose helper check failed here: not offered or downloaded again. A higher one is. */
let failedVersion: string | null = null
let runningVersion = ''
/** Never true for the running version: a feed that names it has nothing to offer, not a version to warn about. */
export const isFailedVersion = (version: unknown): boolean =>
  failedVersion !== null && version === failedVersion && version !== runningVersion

/** The quarantined state, so a newer download that fails puts its rollback link back. */
let quarantineState: UpdateLifecycleState | null = null

export function keepQuarantine(next: UpdateLifecycleState): UpdateLifecycleState {
  if (next.phase === 'helpers-quarantined') {
    const { deferred: _deferred, ...state } = next
    quarantineState = state
  }
  return quarantineState && (next.phase === 'error' || next.phase === 'verify-failed') ? quarantineState : next
}

export function resetQuarantineForTests(): void {
  quarantinedFrom = undefined
  failedVersion = null
  runningVersion = ''
  quarantineState = null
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

/**
 * Starts the boot check. `gate` settles with it, or after 30 s if the receipt has still not been read: a disk read
 * that hangs must not stop update checks. Once it is read, the helper check has its own limit.
 */
export function startBootReconcile(
  deps: ReconcileDeps,
  dispatch: (event: UpdateEvent) => void,
  channel: () => BlockedChannel
): { run: Promise<void>; gate: Promise<void> } {
  let receiptRead = (): void => {}
  const read = new Promise<void>((resolve) => (receiptRead = resolve))
  const run = runBootReconcile(deps, dispatch, channel, receiptRead)
  const gate = new Promise<void>((resolve) => {
    const cancel = scheduleTimeout(resolve, BOOT_WAIT_MS)
    void read.then(cancel)
    const done = (): void => {
      cancel()
      resolve()
    }
    void run.then(done, done)
  })
  return { run, gate }
}

const REVERIFY_LIMIT_MS = 60_000

/**
 * A helper check that does not end in time is not known, neither passed nor failed: a slow disk or antivirus says
 * nothing about the version. The helpers stay held however it ends later, and the next launch checks again.
 */
function reverifyInTime(deps: ReconcileDeps): Promise<HelperVerdict[]> {
  return new Promise((resolve, reject) => {
    let late = false
    const cancel = scheduleTimeout(() => {
      late = true
      resolve([{ id: 'reverify', result: 'skipped', reason: 'timeout' }])
    }, REVERIFY_LIMIT_MS)
    void deps
      .reverify()
      .then(resolve, reject)
      .finally(() => {
        // The check sets helper trust itself when it ends; past the limit that must not release the helpers.
        if (late) setHelperTrust('quarantined')
        else cancel()
      })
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
async function runBootReconcile(
  deps: ReconcileDeps,
  dispatch: (event: UpdateEvent) => void,
  channel: () => BlockedChannel,
  receiptRead: () => void
): Promise<void> {
  const dir = deps.userDataDir()
  // Synchronous, before the first await: helpers are held back until the receipt says whether an update just
  // installed. Released again below the moment we know nothing needs re-checking.
  setHelperTrust('pending')
  runningVersion = deps.currentVersion
  failedVersion = await readFailedVersion(dir)
  let receipt = await readInstallReceipt(dir)
  receiptRead()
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
  // The rollback link's label and target: the last version that passed, not one that was itself quarantined.
  const rollbackTo = receipt.quarantinedFrom ?? receipt.fromVersion
  dispatch({ type: 'boot', outcome, fromVersion: rollbackTo, toVersion: receipt.toVersion })
  let helpers: HelperVerdict[]
  try {
    helpers = await reverifyInTime(deps)
  } catch {
    helpers = [{ id: 'reverify', result: 'fail', reason: 'error' }]
  }
  const notKnown = helpers.some((h) => h.reason === 'timeout')
  const ok = !notKnown && !helpers.some((h) => h.result === 'fail')
  setHelperTrust(ok ? 'trusted' : 'quarantined')
  if (ok) {
    if (failedVersion === deps.currentVersion) {
      failedVersion = null
      await writeFailedVersion(dir, null)
    }
    dispatch({ type: 'helpers', ok, helpers })
    await clearInstallReceipt(dir)
    return
  }
  quarantinedFrom = rollbackTo
  if (!notKnown) {
    failedVersion = deps.currentVersion
    await writeFailedVersion(dir, failedVersion).catch(() => {
      /* still refused for as long as this process runs */
    })
  }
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
  // Nothing is known to be wrong: held, with no link and no notice. A newer version is still taken.
  if (notKnown) return dispatch({ type: 'helpers', ok, helpers })
  // Company-managed and Store installs get no link: the next deployment would undo it, or add a second copy.
  const blocked = channel()
  const rollbackUrl = blocked ? undefined : `${RELEASES_TAG_BASE}v${rollbackTo}`
  dispatch({
    type: 'helpers',
    ok,
    helpers,
    ...(rollbackUrl ? { rollbackUrl } : {}),
    ...(blocked === 'store' ? { channel: blocked } : {})
  })
  const advice =
    blocked === 'store'
      ? UPDATE_STORE_COPY
      : blocked
        ? UPDATE_ASK_IT_COPY
        : 'Open Settings to reinstall the previous version.'
  notify('Métis needs a closer look', `${UPDATE_QUARANTINE_COPY}. ${advice}`)
}
