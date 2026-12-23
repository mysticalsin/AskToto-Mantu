import { app, net, Notification, type BrowserWindow } from 'electron'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { UpdateBusyReason, UpdateInstallResult, UpdateLifecycleState } from '@shared/update-lifecycle'
import { startInterval } from './infra/scheduler/timers'
import {
  dropInstallReceipt,
  isFailedVersion,
  keepQuarantine,
  newReceipt,
  resetQuarantineForTests,
  startBootReconcile,
  type ReconcileDeps
} from './update/boot-reconcile'
import { setHelperTrust } from './update/helper-quarantine'
import { isPerMachineInstall } from './update/machine-install'
import { registerQuitInstaller } from './update/quit-install'
import { stagedFileSha512Base64, stagedFileSize } from './update/staged-file'
import {
  transition,
  verifyStagedDownload,
  type StagedDownloadInfo,
  type StagedVerifyDeps,
  type UpdateEvent
} from './update/update-lifecycle'
import { writeInstallReceipt } from './update/update-receipt'
import { isNewerVersion } from './update/version-compare'
import { brandedAppName } from '@shared/brand-name'
import { IPC, type UpdateCheckResult } from '@shared/ipc'
// Via logger.ts, never electron-log directly: redirects non-app processes out of the user's log.
import { mainLog as log } from './logger'
import { subscribeWillQuit } from './lifecycle/quit-listeners'
import { showQuietNotification } from './quiet-output'
import { readTrustedAdminManaged } from './win-security'
import { meetingListening, whenMeetingOver } from './infra/scheduler/meeting-quiet'

/** Enterprise governance: IT can freeze the version fleet-wide by deploying an admin managed-config with
 *  `{ "disableAutoUpdate": true }`. Only the ADMIN (machine) policy is honored — and on Windows only via
 *  the ACL-trusted path — so a standard user cannot turn their own updates on or off. */
/** Pure: does this managed-config JSON text set `disableAutoUpdate: true`? Exported for tests. Any
 *  non-true value, missing key, or malformed JSON = not disabled (fail-open to updates on garbage). */
export function configDisablesAutoUpdate(configText: string): boolean {
  try {
    return JSON.parse(configText)?.disableAutoUpdate === true
  } catch {
    return false
  }
}

function autoUpdateDisabledByPolicy(): boolean {
  // readTrustedAdminManaged() reads through the same held fd that verified win32 admin-trust, closing
  // the check-path/read-path TOCTOU a `trustedAdminManagedPath() ? readFileSync(path) : ...` pattern
  // would reopen.
  const content = readTrustedAdminManaged()
  return content ? configDisablesAutoUpdate(content) : false
}

/** Pure: the admin managed-config's private update feed URL, or null. Only an https:// URL is honored —
 *  anything else (http, a path, garbage, malformed JSON) means "use the built-in feed". Exported for
 *  tests. */
export function configUpdateFeedUrl(configText: string): string | null {
  try {
    const v = (JSON.parse(configText) as { updateFeedUrl?: unknown })?.updateFeedUrl
    return typeof v === 'string' && /^https:\/\//i.test(v.trim()) ? v.trim() : null
  } catch {
    return null
  }
}

/**
 * Enterprise: point electron-updater at an internally hosted feed instead of the public GitHub repo.
 * Deliberately ADMIN-policy only (same ACL-trusted path as disableAutoUpdate) — a per-user or
 * user-writable config must never be able to redirect the update channel, because whoever controls the
 * feed controls what binary gets offered. Signature verification (verifyUpdateCodeSignature) still
 * applies to whatever the feed serves; this is routing, not trust. The feed is a `generic` provider:
 * an HTTPS directory serving latest.yml + the installer, which IT can host on any internal static host.
 */
function applyAdminUpdateFeed(autoUpdater: { setFeedURL: (opts: { provider: string; url: string }) => void }): void {
  const content = readTrustedAdminManaged()
  const url = content ? configUpdateFeedUrl(content) : null
  if (url) {
    autoUpdater.setFeedURL({ provider: 'generic', url })
    log.info(`[updater] using the org's private update feed (admin policy): ${url}`)
  }
}

/** The org's admin-policy update feed, or null. The manual check and Update now both follow it (D7-6). */
function adminUpdateFeedUrl(): string | null {
  const content = readTrustedAdminManaged()
  return content ? configUpdateFeedUrl(content) : null
}

/** Which channel rule forbids this install from consuming the shared Métis release feed, or null. */
export type BlockedUpdateChannel = 'store' | 'policy'

/**
 * ONE predicate, because BOTH entry points have to honor it: the silent electron-updater flow below and
 * the manual Settings → About check, which auto-fires whenever the About tab mounts. While these lived
 * only inside initAutoUpdate, the manual check queried the shared feed unconditionally and offered a
 * Store package an out-of-band download link, and a fleet its own IT had frozen a version it should not see.
 * - The Store (MSIX/AppX) build must never self-update: updating a packaged app is the Store's job, and
 *   a packaged app installing software outside its own package is a certification violation. Electron
 *   sets process.windowsStore for any MSIX/AppX package. Without this the only thing keeping the updater
 *   quiet is that electron-builder happens not to write app-update.yml for an appx-only target — and that
 *   does not hold when the nsis and appx targets share release/win-unpacked (which both CI and the
 *   documented Store flow do), because AppXTarget packs the whole directory. The Store copy would then
 *   download the 1.4 GB NSIS installer and either promise a restart that never installs, or lay down a
 *   second non-Store copy alongside itself.
 * - The IT kill-switch freezes the version fleet-wide (staged-rollout control).
 * - A per-machine (MSI) install is versioned by IT too; this updater would add a second, per-user copy.
 */
export function blockedUpdateChannel(): BlockedUpdateChannel | null {
  if ((process as NodeJS.Process & { windowsStore?: boolean }).windowsStore) return 'store'
  // Packaged only: a developer's node can live under Program Files too.
  if (autoUpdateDisabledByPolicy() || (app.isPackaged && isPerMachineInstall())) return 'policy'
  return null
}

const BLOCKED_LOG: Record<BlockedUpdateChannel, string> = {
  store: "Store package — updates are the Store's job, skipping",
  policy: 'managed install (policy or per-machine), skipping auto-update'
}

/** What the Settings → About row says instead of linking to a feed this install must not install from. */
const BLOCKED_MESSAGE: Record<BlockedUpdateChannel, string> = {
  store: 'Updates for this package come from the Microsoft Store.',
  policy: 'Updates are managed by your organisation.'
}

const ORG_FEED_MESSAGE = "Updates come from your organisation's update server."
const FAILED_VERSION_MESSAGE = 'The newest version failed its check on this computer. A later one will be offered.'

// ── Manual "Check for updates" (Settings → About) ────────────────────────────────────────────────
// electron-updater's silent flow above covers signed builds; this explicit check exists so EVERY build
// — including unsigned macOS ones, where electron-updater cannot install — can still tell the user a
// newer version was published and point them at the download page. Keep owner/repo in sync with
// electron-builder.yml's `publish` block (the public Metis-Releases feed).
const RELEASES_API = 'https://api.github.com/repos/mysticalsin/Metis-Releases/releases/latest'
const RELEASES_PAGE = 'https://github.com/mysticalsin/Metis-Releases/releases/latest'
const CHECK_TIMEOUT_MS = 8000

// Moved to update/version-compare.ts so the staged-download verifier can share it without an import cycle.
export { isNewerVersion }

/** Latest must be a published, non-prerelease tag. Draft / prerelease is not QA-approved. */
export function latestReleaseIsOfferable(payload: unknown): boolean {
  if (!payload || typeof payload !== 'object') return false
  const p = payload as { tag_name?: unknown; draft?: unknown; prerelease?: unknown }
  if (typeof p.tag_name !== 'string' || !p.tag_name.trim()) return false
  if (p.draft === true || p.prerelease === true) return false
  return true
}

function releaseAssetNames(payload: unknown): string[] {
  const assets = (payload as { assets?: unknown } | null)?.assets
  if (!Array.isArray(assets)) return []
  return assets
    .map((asset) => (asset as { name?: unknown } | null)?.name)
    .filter((name): name is string => typeof name === 'string')
    .map((name) => name.trim())
    .filter((name) => name.length > 0)
}

/** Filenames a public Latest must carry for the supported Mac and Windows installers. */
export const LATEST_REQUIRED_ASSET_PATTERNS = [
  /^Metis-\d+\.\d+\.\d+\.dmg$/,
  /^Metis-Setup-\d+\.\d+\.\d+\.exe$/
] as const

/** Require this platform's installer and update metadata before offering the release. */
export function latestReleaseHasApprovedInstallers(
  payload: unknown,
  version: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  const names = releaseAssetNames(payload)
  if (platform === 'darwin') {
    return [`Metis-${version}.dmg`, `Metis-${version}.zip`, 'latest-mac.yml'].every((required) =>
      names.includes(required)
    )
  }
  if (platform === 'win32') {
    return [`Metis-Setup-${version}.exe`, 'latest.yml'].every((required) => names.includes(required))
  }
  return LATEST_REQUIRED_ASSET_PATTERNS.every((re) => names.some((name) => re.test(name)))
}

/** Pure: turn a GitHub "latest release" API payload into an UpdateCheckResult. Exported for tests. */
export function parseLatestRelease(payload: unknown, current: string): UpdateCheckResult {
  if (!latestReleaseIsOfferable(payload)) {
    return {
      ok: false,
      current,
      error: 'No QA-approved Latest release is published yet.'
    }
  }
  const tag = (payload as { tag_name?: unknown } | null)?.tag_name
  const htmlUrl = (payload as { html_url?: unknown } | null)?.html_url
  if (typeof tag !== 'string' || !tag.trim()) {
    return { ok: false, current, error: 'The release feed returned no version tag.' }
  }
  const latest = tag.trim().replace(/^v/i, '')
  const available = isNewerVersion(latest, current)
  const url = typeof htmlUrl === 'string' && /^https:\/\//i.test(htmlUrl) ? htmlUrl : RELEASES_PAGE
  if (!available) {
    return {
      ok: true,
      current,
      latest,
      available: false,
      url
    }
  }
  if (!latestReleaseHasApprovedInstallers(payload, latest, process.platform)) {
    return {
      ok: false,
      current,
      error: `Version ${latest} is being prepared for this computer. Check back soon.`
    }
  }
  return {
    ok: true,
    current,
    latest,
    available: true,
    // Only ever open an https URL the feed itself provided; anything else falls back to the fixed page.
    url
  }
}

/** One on-demand check against the public releases feed. Never throws — every failure comes back as a
 *  short human-readable `error` for the Settings row. Uses Electron's net.fetch (honors the system
 *  proxy/PAC; plain fetch() in the main process does not — the exact bug behind commit 2a565de). */
let currentGetWin: (() => BrowserWindow | null) | null = null

export async function checkForUpdateNow(): Promise<UpdateCheckResult> {
  const current = app.getVersion()
  // Answer from the channel's own rule BEFORE touching the network: this runs on every About open, so an
  // unguarded check both contacts the shared feed from installs that must never consume it and renders a
  // download link to the wrong installer. Reported as a plain message rather than a version comparison —
  // there is nothing on that feed this install is allowed to follow.
  const blocked = blockedUpdateChannel()
  if (blocked) return { ok: false, current, error: BLOCKED_MESSAGE[blocked] }
  // A device with an org feed installs from THAT feed, so the public GitHub version and release link would
  // be wrong on both counts. Say where updates come from instead of showing a version it never installs.
  if (adminUpdateFeedUrl()) return { ok: false, current, error: ORG_FEED_MESSAGE }
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), CHECK_TIMEOUT_MS)
  try {
    const resp = await net.fetch(RELEASES_API, {
      headers: { Accept: 'application/vnd.github+json' },
      signal: ctrl.signal
    })
    if (!resp.ok) {
      return {
        ok: false,
        current,
        error:
          resp.status === 404 ? 'No published release found yet.' : `The release feed answered HTTP ${resp.status}.`
      }
    }
    const payload = await resp.json()
    const parsed = parseLatestRelease(payload, current)
    if (parsed.ok && isFailedVersion(parsed.latest)) return { ok: false, current, error: FAILED_VERSION_MESSAGE }
    if (parsed.ok && parsed.available && parsed.latest) {
      const rawBody = (payload as { body?: unknown } | null)?.body
      const notes = typeof rawBody === 'string' ? rawBody.trim() || undefined : undefined
      try {
        currentGetWin?.()?.webContents.send(IPC.updateAvailable, { version: parsed.latest, notes })
      } catch {
        /* best-effort popup notification */
      }
    }
    return parsed
  } catch {
    return { ok: false, current, error: 'Could not reach the update feed. Check your connection and try again.' }
  } finally {
    clearTimeout(timer)
  }
}

// ── Update lifecycle (G86) ───────────────────────────────────────────────────────────────────────
// Download and install are separate steps. Nothing here relaunches the app by itself: only requestInstall
// (the user's "Install and relaunch" click) does, and it defers while capture or a task is running.

/** What the updater needs from the app. Injected so the busy sources stay in index.ts and tests stay hermetic. */
export interface UpdaterDeps {
  /** Why an install must wait right now (meeting, dictation, conversation, task, import); empty when idle. */
  busyReasons(): UpdateBusyReason[]
  userDataDir(): string
  verify: Pick<StagedVerifyDeps, 'fileSize' | 'sha512Base64'>
  idlePollMs?: number
}

function defaultUpdaterDeps(): UpdaterDeps {
  return {
    busyReasons: () => [],
    userDataDir: () => app.getPath('userData'),
    verify: { fileSize: stagedFileSize, sha512Base64: stagedFileSha512Base64 }
  }
}

let activeDeps: UpdaterDeps = defaultUpdaterDeps()
let lifecycle: UpdateLifecycleState = { phase: 'idle' }
const stateListeners = new Set<(state: UpdateLifecycleState) => void>()
let offeredVersion: string | undefined
let stopIdlePoll: (() => void) | null = null
/** The 6h recheck. will-quit clears it, and so does stopUpdaterForQuit, because app.exit() skips will-quit. */
let updaterRecheck: ReturnType<typeof setInterval> | null = null
let releaseUpdaterQuit: (() => void) | null = null
let activeDownload: Promise<unknown> | null = null
let explicitDownloadRequested = false
/** Counts staged downloads so a hash read that finishes after a newer download began is not applied to it. */
let verifyRun = 0
let updaterRef: { downloadUpdate(): Promise<unknown>; autoInstallOnAppQuit: boolean } | null = null

/** Test-only: module state outlives a single test, so suites reset it between cases. */
/** Stop the idle poll and the 6h recheck. will-quit and app.exit share this one path. */
export function stopUpdaterForQuit(): void {
  stopIdlePoll?.()
  stopIdlePoll = null
  if (updaterRecheck) {
    clearInterval(updaterRecheck)
    updaterRecheck = null
  }
  const release = releaseUpdaterQuit
  releaseUpdaterQuit = null
  release?.()
}

export function resetUpdateLifecycleForTests(): void {
  stopUpdaterForQuit()
  lifecycle = { phase: 'idle' }
  stateListeners.clear()
  offeredVersion = undefined
  activeDownload = null
  explicitDownloadRequested = false
  verifyRun = 0
  updaterRef = null
  bootReconcile = null
  resetQuarantineForTests()
  downloadInFlight = false
  activeDeps = defaultUpdaterDeps()
  setHelperTrust('trusted')
}

export function getUpdateState(): UpdateLifecycleState {
  return lifecycle
}

/** Subscribe to every lifecycle transition (the IPC layer pushes these to the main window). */
export function onUpdateState(listener: (state: UpdateLifecycleState) => void): () => void {
  stateListeners.add(listener)
  return () => stateListeners.delete(listener)
}

function dispatch(event: UpdateEvent): void {
  const next = keepQuarantine(transition(lifecycle, event))
  if (next === lifecycle) return
  lifecycle = next
  log.info('[updater] phase', next.phase) // phase names only
  syncIdlePoll()
  for (const listener of stateListeners) {
    try {
      listener(lifecycle)
    } catch {
      /* a throwing subscriber must not break the updater */
    }
  }
}

function syncIdlePoll(): void {
  // `deferred` is only ever set while something waits for the app to turn idle, quarantined installs included.
  const deferred = lifecycle.deferred !== undefined
  if (deferred && !stopIdlePoll) stopIdlePoll = startInterval(idleTick, activeDeps.idlePollMs ?? 15_000)
  else if (!deferred && stopIdlePoll) {
    stopIdlePoll()
    stopIdlePoll = null
  }
}

/** The app turned idle: re-offer a deferred install through the quiet gate, or start a deferred download. Never relaunches. */
function idleTick(): void {
  if (activeDeps.busyReasons().length > 0) return
  const before = lifecycle.phase
  if (before === 'helpers-quarantined' && offeredVersion) {
    dispatch({ type: 'available', version: offeredVersion, busy: [] })
  } else dispatch({ type: 'idle' })
  if (before === 'install-deferred') {
    showQuietNotification({
      title: 'Update ready to install',
      body: `${brandedAppName(app.name)} can restart into version ${lifecycle.version ?? 'the new version'} now. Nothing was closed.`,
      systemNotice: true
    })
  } else if (lifecycle.phase === 'available' && updaterRef) {
    void beginDownload(updaterRef).catch(() => {
      /* already logged by the 'error' listener */
    })
  }
}

function beginDownload(updater: NonNullable<typeof updaterRef>): Promise<unknown> {
  if (activeDownload) return activeDownload
  dispatch({ type: 'download-start' })
  const p = Promise.resolve(updater.downloadUpdate())
  activeDownload = p
  const settle = (): void => {
    if (activeDownload === p) activeDownload = null
  }
  void p.then(settle, settle)
  return p
}

/** The user chose Install and relaunch. Defers (and says why) while capture or a task is running. */
export async function requestInstall(
  deps: Pick<UpdaterDeps, 'busyReasons' | 'userDataDir'> = activeDeps
): Promise<UpdateInstallResult> {
  const to = lifecycle.version
  if ((lifecycle.phase !== 'ready' && lifecycle.phase !== 'install-deferred') || !to) {
    return { installed: false, reason: 'not-ready' }
  }
  const busy = deps.busyReasons()
  if (busy.length > 0) {
    dispatch({ type: 'install', busy })
    return { installed: false, deferred: busy }
  }
  const dir = deps.userDataDir()
  try {
    await writeInstallReceipt(dir, newReceipt(app.getVersion(), to, true))
  } catch {
    return { installed: false, reason: 'receipt-failed' }
  }
  // Capture can start while the receipt is written; look again immediately before the relaunch.
  const again = deps.busyReasons()
  if (again.length > 0) {
    await dropInstallReceipt(dir, app.getVersion(), to)
    dispatch({ type: 'install', busy: again })
    return { installed: false, deferred: again }
  }
  dispatch({ type: 'install', busy: [] })
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    require('electron-updater').autoUpdater.quitAndInstall()
    return { installed: true }
  } catch {
    await dropInstallReceipt(dir, app.getVersion(), to)
    return { installed: false, reason: 'install-failed' }
  }
}

export type { ReconcileDeps }

/** Set while the boot result is still being read; the first feed check waits for it, but not for ever. */
let bootReconcile: Promise<void> | null = null

export function reconcileAfterUpdate(deps: ReconcileDeps): Promise<void> {
  const { run, gate: settled } = startBootReconcile(deps, dispatch, blockedUpdateChannel)
  const gate: Promise<void> = settled.then(() => {
    if (bootReconcile === gate) bootReconcile = null
  })
  bootReconcile = gate
  return run
}

/** True only while a download THIS process started (Settings → "Download & install") is running.
 *  electron-updater emits one 'error' event for every failure — the silent boot / 6-hourly check
 *  included — and turning an untouched Settings row into a scary failure the user never asked for is
 *  worse than staying quiet, so only an in-flight download may raise a user-facing error. */
let downloadInFlight = false

/** Result of asking the app to download-and-install an update in place (Settings → Update now). */
export interface UpdateDownloadStart {
  /** True when the electron-updater download was kicked off; progress/ready then arrive via IPC events. */
  started: boolean
  /** Why it could not start in-app (channel blocked, portable, or not the installed app) — the UI then
   *  falls back to the download-page link. Absent when started. */
  reason?: string
}

/**
 * Trigger the in-app download+install (Settings "Update now" button). electron-updater's autoDownload is
 * on and initAutoUpdate (same guards, on boot) already registered the download-progress / update-downloaded
 * listeners that stream to the renderer — this just kicks a fresh find-and-download, so the Settings row can
 * show "Downloading… X%" and then "Restart & install" (quitAndInstall via IPC.updateInstall). Only the
 * installed, non-blocked build can self-install; every other case returns a reason so the UI shows the
 * download-page link instead of a button that could never finish.
 */
export async function startUpdateDownload(): Promise<UpdateDownloadStart> {
  const blocked = blockedUpdateChannel()
  if (blocked) return { started: false, reason: BLOCKED_MESSAGE[blocked] }
  if (process.platform === 'win32' && process.env.PORTABLE_EXECUTABLE_FILE) {
    return {
      started: false,
      reason: 'This portable build cannot self-install — use the installer from the releases page.'
    }
  }
  if (!app.isPackaged) return { started: false, reason: 'In-app update is only available in the installed app.' }
  if ((process as NodeJS.Process & { mas?: boolean }).mas) {
    return { started: false, reason: 'Updates for this build come from the App Store.' }
  }
  // Same GitHub Latest gate as Settings → Check. electron-updater reads latest.yml; this call
  // refuses draft / prerelease / "not newer" so the button cannot start a download the feed
  // must not offer. Bob QA + Ultron stamp is what publishes Latest.
  // With an org feed the public gate is the wrong authority; electron-updater compares versions against the
  // org feed itself, and the download below only starts when that feed has something newer.
  if (!adminUpdateFeedUrl()) {
    const feed = await checkForUpdateNow()
    if (!feed.ok) return { started: false, reason: feed.error }
    if (!feed.available) {
      return { started: false, reason: 'No QA-approved update is available.' }
    }
  }
  if (['verifying', 'ready', 'install-deferred', 'installing'].includes(lifecycle.phase)) {
    return { started: false, reason: 'The update is already downloaded. Choose Install and relaunch.' }
  }
  // electron-updater would download anyway, and the boot check could then overwrite the new install receipt.
  if (lifecycle.phase === 'post-verify') {
    return { started: false, reason: 'Métis is still checking the last update. Try again in a minute.' }
  }
  explicitDownloadRequested = true
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { autoUpdater } = require('electron-updater')
    applyAdminUpdateFeed(autoUpdater)
    // checkForUpdates() resolves as soon as the FEED answers. autoDownload is off (download and install are
    // separate steps), so an explicit Download starts the download itself; "started" can only mean
    // "there is a download to watch".
    const checked = (await autoUpdater.checkForUpdates()) as {
      downloadPromise?: Promise<unknown> | null
      isUpdateAvailable?: boolean
      updateInfo?: { version?: string }
    } | null
    // An org feed skips the public check above, so the failed version is refused here too.
    if (isFailedVersion(checked?.updateInfo?.version)) return { started: false, reason: FAILED_VERSION_MESSAGE }
    const downloadPromise = checked?.downloadPromise ?? (checked?.isUpdateAvailable ? beginDownload(autoUpdater) : null)
    if (!downloadPromise) return { started: false, reason: 'No update is available to download right now.' }
    dispatch({ type: 'download-start' })
    downloadInFlight = true
    // Own the promise electron-updater hands back. Its failure is reported to the renderer by the 'error'
    // listener in initAutoUpdate; left unheld it also reaches index.ts's unhandledRejection hook, which
    // persists an app.crash audit line and a crash-*.log for a download that merely failed.
    const settle = (): void => {
      downloadInFlight = false
    }
    void downloadPromise.then(settle, settle)
    return { started: true }
  } catch (e) {
    return { started: false, reason: (e as Error)?.message || 'Could not start the update download.' }
  } finally {
    explicitDownloadRequested = false
  }
}

type DownloadedEvent = StagedDownloadInfo & {
  releaseNotes?: string | Array<{ note?: string | null }> | null
}

/** A downloaded file is staged, not trusted: it reaches `ready` only after its hash and version check out. */
async function onUpdateDownloaded(
  i: DownloadedEvent,
  autoUpdater: { autoInstallOnAppQuit: boolean },
  getWin: () => BrowserWindow | null
): Promise<void> {
  log.info('[updater] downloaded', i?.version)
  // electron-updater settles the download promise right after this event, i.e. while the hash is still being
  // read below, so whether the user is watching this download is read now, not after the await.
  const watched = downloadInFlight
  const run = ++verifyRun
  dispatch({ type: 'downloaded', version: typeof i?.version === 'string' ? i.version : '' })
  // Hashing a whole installer waits for the meeting, unless the user is watching this download.
  if (!watched && meetingListening()) await whenMeetingOver()
  let verdict: Awaited<ReturnType<typeof verifyStagedDownload>>
  try {
    verdict = await verifyStagedDownload(i ?? {}, {
      currentVersion: app.getVersion(),
      offeredVersion,
      ...activeDeps.verify
    })
  } catch {
    verdict = { ok: false, reason: 'no-file' }
  }
  // A verdict only counts for the download that asked and only if the lifecycle takes it. A stale one (an error and a
  // retry happened during the hash read, or the update is already ready) must not touch a flag, an IPC or a receipt.
  if (run !== verifyRun) return
  const before = lifecycle
  dispatch({ type: 'verified', ok: verdict.ok })
  if (lifecycle === before) return
  if (!verdict.ok) {
    autoUpdater.autoInstallOnAppQuit = false
    log.warn('[updater] staged download rejected:', verdict.reason)
    if (watched) {
      downloadInFlight = false
      getWin()?.webContents.send(IPC.updateError, {
        message:
          'The downloaded update could not be verified, so it was not installed. Open the download page to install manually.'
      })
    }
    return
  }
  autoUpdater.autoInstallOnAppQuit = true
  // A verified update can now install on a quit the user chooses, a path that never reaches requestInstall. Leave
  // the receipt now so the next boot can tell a finished install from one that never happened.
  if (lifecycle.version) {
    const staged = newReceipt(app.getVersion(), lifecycle.version, false)
    void writeInstallReceipt(activeDeps.userDataDir(), staged).catch(() => {
      /* without a receipt the next boot simply skips post-update helper verification */
    })
  }
  // Ship the release notes (the GitHub release body) with the version so the in-app UpdateReadyToast
  // can show a "What's new" panel — the user sees what changed before choosing to restart & apply.
  const raw = i?.releaseNotes
  const notes =
    typeof raw === 'string'
      ? raw.trim() || undefined
      : Array.isArray(raw)
        ? raw
            .map((x) => String(x?.note ?? ''))
            .filter(Boolean)
            .join('\n\n')
            .trim() || undefined
        : undefined
  getWin()?.webContents.send(IPC.updateDownloaded, { version: i?.version, notes })
  // The OS notification checkForUpdatesAndNotify used to raise (see check() below for why it is gone).
  // Skipped for a download the user started from Settings — they are already watching that row, and the
  // in-app UpdateReadyToast lands either way.
  if (!watched && Notification.isSupported())
    showQuietNotification({
      title: 'A new update is ready to install',
      body: `${brandedAppName(app.name)} version ${i?.version} is downloaded and verified. It installs when you choose Install and relaunch${process.platform === 'darwin' ? '' : ', or when you quit'}.`,
      systemNotice: true
    })
}

/** A 404 means the releases repo/feed doesn't exist (yet) — distinct from a transient network/server
 *  error, which should keep logging normally so a real outage stays visible. */
const isNotFound = (e: unknown): boolean =>
  (e as { statusCode?: number } | null)?.statusCode === 404 || /\b404\b/.test(String((e as Error)?.message ?? e))

/** Enterprise auto-update. Only runs in the packaged app; needs a real `publish` host (electron-builder.yml).
 *  Takes a GETTER rather than a captured window reference: if createWindow() threw during boot, the
 *  captured value would be permanently null even after ensureWindow() later self-heals and reassigns the
 *  module-level `win` — the update-downloaded toast would then be dead for the rest of the process life.
 *  Reading through the getter at send time always sees the live window. */
export function initAutoUpdate(getWin: () => BrowserWindow | null, deps?: Partial<UpdaterDeps>): void {
  currentGetWin = getWin
  activeDeps = { ...defaultUpdaterDeps(), ...deps }
  const blocked = blockedUpdateChannel()
  if (blocked) {
    log.info(`[updater] ${BLOCKED_LOG[blocked]}`)
    return
  }
  // A portable .exe has no fixed install location electron-updater can replace — it's just a file the
  // user launched directly. Bail before any wiring so we never download an update we can't install and
  // never show UpdateReadyToast promising an install that will never happen.
  if (process.platform === 'win32' && process.env.PORTABLE_EXECUTABLE_FILE) {
    log.info('[updater] portable build — auto-update unavailable, skipping')
    return
  }
  if (!app.isPackaged) return
  if ((process as NodeJS.Process & { mas?: boolean }).mas) return
  // Skip if no real update host is configured (placeholder) — avoids failing checks every launch.
  try {
    const yml = readFileSync(join(process.resourcesPath, 'app-update.yml'), 'utf8')
    if (yml.includes('REPLACE-WITH')) {
      log.info('[updater] no update host configured — skipping auto-update')
      return
    }
  } catch {
    return // no app-update.yml → updates not set up
  }
  try {
    // Lazy-required: electron-updater's require tree costs real time at every process boot even though
    // both early returns above already skip this function entirely in dev and in any unconfigured build
    // — only a packaged build with a real update host ever needs it loaded.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { autoUpdater } = require('electron-updater')
    applyAdminUpdateFeed(autoUpdater)
    autoUpdater.logger = log
    log.transports.file.level = 'info'
    updaterRef = autoUpdater
    // Download and install are distinct steps: a background check only reaches 'available', the download
    // starts below when idle (or when the user asks), and a quit installs only after staged verification.
    autoUpdater.autoDownload = false
    autoUpdater.autoInstallOnAppQuit = false
    // Latest is the only channel. A prerelease or draft must never be offered or installed, even if
    // someone uploaded latest.yml beside one. QA + Ultron stamp is what makes a tag Latest.
    autoUpdater.allowPrerelease = false
    autoUpdater.allowDowngrade = false
    // AppUpdater's own constructor registers a default 'error' listener that unconditionally logs the
    // full stack via its logger, regardless of cause — on a 404 that's a full HttpError stack PLUS our
    // own warn below PLUS the check() rejection below (electron-updater both emits 'error' AND rethrows
    // into the promise), three lines for the exact same failure every launch.
    // Replace the default listener with our own so a 404 — the releases repo not existing yet, an
    // already-diagnosed, expected state — logs just one short line, while every other error keeps its
    // current (full-stack) visibility. Safe: an EventEmitter only throws on an unhandled 'error' emit
    // when there are NO listeners at all, and we always add one right after removing the default.
    autoUpdater.removeAllListeners('error')
    autoUpdater.on('error', (e: Error) => {
      dispatch({ type: 'error' })
      if (isNotFound(e)) {
        log.warn('[updater] update feed not available (404)')
        return
      }
      // A download the user is watching just died. Tell the renderer so the Settings row leaves its
      // progress bar and offers the download page — the message is ours, never electron-updater's, whose
      // text embeds the feed URL and request context (nothing crosses the bridge unredacted).
      if (downloadInFlight) {
        downloadInFlight = false
        getWin()?.webContents.send(IPC.updateError, {
          message: 'The update download failed. Open the download page to install manually.'
        })
      }
      // Non-404: keep the same full-stack visibility the removed default listener used to provide.
      log.warn('[updater] error', e?.stack || e?.message || e)
    })
    autoUpdater.on(
      'update-available',
      (i: { version?: string; releaseNotes?: string | Array<{ note?: string | null }> | null }) => {
        log.info('[updater] update-available', i?.version)
        if (typeof i?.version !== 'string' || !i.version || isFailedVersion(i.version)) return
        // An explicit Download works at any time; a background offer waits while capture or a task is running.
        const before = lifecycle
        dispatch({
          type: 'available',
          version: i.version,
          busy: explicitDownloadRequested ? [] : activeDeps.busyReasons()
        })
        // Staged verification compares against the offer the lifecycle accepted. An offer it ignored (a download or
        // verification is already under way) must not move that target.
        if (lifecycle !== before) {
          offeredVersion = i.version
          const rawNotes = i?.releaseNotes
          const notes =
            typeof rawNotes === 'string'
              ? rawNotes.trim() || undefined
              : Array.isArray(rawNotes)
                ? rawNotes
                    .map((x) => String(x?.note ?? ''))
                    .filter(Boolean)
                    .join('\n\n')
                    .trim() || undefined
                : undefined
          getWin()?.webContents.send(IPC.updateAvailable, { version: i.version, notes })
        }
        if (!explicitDownloadRequested && lifecycle.phase === 'available') {
          void beginDownload(autoUpdater).catch(() => {
            /* already logged by the 'error' listener above */
          })
        }
      }
    )
    autoUpdater.on('update-downloaded', (i: DownloadedEvent) => {
      registerQuitInstaller(autoUpdater) // before the check below turns the flag on or off for good
      void onUpdateDownloaded(i, autoUpdater, getWin)
    })
    stopUpdaterForQuit()
    // Stream download progress to the renderer so the update UI can show a "Downloading… X%" state rather
    // than a silent wait before the ready toast appears.
    autoUpdater.on('download-progress', (p: { percent?: number }) => {
      getWin()?.webContents.send(IPC.updateProgress, { percent: Math.round(p?.percent ?? 0) })
    })
    // NOT checkForUpdatesAndNotify: its notification hangs off a promise we cannot reach, so every failed
    // background download became an unhandledRejection and a crash log. We hold the download promise, the
    // update-downloaded listener notifies, and the 'error' listener logs, so the duplicate is swallowed here.
    const check = (): void => {
      if (meetingListening()) return void whenMeetingOver().then(() => updaterRecheck === recheck && check())
      const was = lifecycle.phase
      dispatch({ type: 'check' })
      // Only a checkable phase, a check already in flight, a deferred offer (a newer release may replace it) or a
      // quarantined install (a newer release is its way out) asks the feed again; a held download, verification or
      // ready update keeps its own version.
      const alsoAsks = ['available-deferred', 'helpers-quarantined']
      if (lifecycle.phase !== 'checking' && !alsoAsks.includes(was)) return
      void autoUpdater
        .checkForUpdates()
        .then((r: { downloadPromise?: Promise<unknown> | null } | null) => {
          void r?.downloadPromise?.catch(() => {
            /* already logged by the 'error' listener above */
          })
        })
        .catch(() => {
          /* already logged by the 'error' listener above */
        })
    }
    // Every 6h, so a long-running app picks up a release the SAME day. Cleared on will-quit: a check resolving
    // mid-teardown can SIGTRAP the process (see backgroundTimers in index.ts).
    const recheck = setInterval(check, 6 * 60 * 60 * 1000)
    updaterRecheck = recheck
    // The boot result must land while the phase is still idle, or the state machine drops it with its rollback link.
    if (bootReconcile) {
      void bootReconcile.then(() => {
        if (updaterRecheck === recheck) check()
      })
    } else check()
    // One will-quit subscriber stops the idle poll and this interval.
    releaseUpdaterQuit = subscribeWillQuit(app, stopUpdaterForQuit)
  } catch (e) {
    log.warn('[updater] init failed', e)
  }
}
