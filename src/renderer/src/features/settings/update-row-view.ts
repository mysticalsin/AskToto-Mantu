import type { UpdateCheckResult } from '@shared/ipc'
import type { UpdateLifecycleState } from '@shared/update-lifecycle'

/** What Settings → About → Updates shows. */
export interface UpdateRowView {
  /** The one control the row offers: a download button, the progress bar, a verifying note, install, or nothing. */
  primary: 'download' | 'progress' | 'verifying' | 'install' | 'none'
  /** The version the control is about. */
  version: string | undefined
  /** The download-page link: 'secondary' beside the download button, 'fallback' once the in-app route failed. */
  link: 'none' | 'secondary' | 'fallback'
  /** Show "You're on the latest version." */
  upToDate: boolean
}

/**
 * Pure. Main owns the update lifecycle; the row is a function of it plus the manual feed check, so a remount, a
 * download that finished while Settings was closed and a late progress event all show the same thing.
 * `refused` is main's answer that this build cannot self-install (portable, Store, managed, dev): only the
 * download page is offered then.
 */
export function updateRowView(
  lifecycle: UpdateLifecycleState,
  result: UpdateCheckResult | null,
  refused = false
): UpdateRowView {
  const offered = result?.ok === true && result.available === true
  switch (lifecycle.phase) {
    case 'downloading':
      return { primary: 'progress', version: lifecycle.version, link: 'none', upToDate: false }
    case 'verifying':
      return { primary: 'verifying', version: lifecycle.version, link: 'none', upToDate: false }
    case 'ready':
    case 'install-deferred':
      return { primary: 'install', version: lifecycle.version, link: 'none', upToDate: false }
    case 'installing':
      return { primary: 'none', version: lifecycle.version, link: 'none', upToDate: false }
    default:
      break
  }
  const version = offered ? result.latest : undefined
  if (refused) return { primary: 'none', version, link: offered ? 'fallback' : 'none', upToDate: false }
  const failed = lifecycle.phase === 'error' || lifecycle.phase === 'verify-failed'
  if (offered) return { primary: 'download', version, link: failed ? 'fallback' : 'secondary', upToDate: false }
  return { primary: 'none', version, link: 'none', upToDate: result?.ok === true }
}

/**
 * What a quarantined install is told: main sends no link where the company or the Store manages versions. A check
 * that only took too long names no failed helper, so nothing is said.
 */
export function rollbackAdvice(lifecycle: UpdateLifecycleState): 'none' | 'link' | 'ask-it' | 'store' {
  if (lifecycle.phase !== 'helpers-quarantined') return 'none'
  if (lifecycle.helpers && !lifecycle.helpers.some((h) => h.result === 'fail')) return 'none'
  if (lifecycle.channel) return 'store'
  return lifecycle.rollbackUrl ? 'link' : 'ask-it'
}

/** The two ways the renderer hears about the lifecycle: a one-off snapshot and main's pushes. */
export interface LifecycleSource {
  getUpdateState(): Promise<UpdateLifecycleState>
  onUpdateState(listener: (state: UpdateLifecycleState) => void): () => void
}

/**
 * Follow main's lifecycle: one snapshot, then every push. The snapshot is only the starting point, so it is dropped
 * if a push already landed (it is older) or the row was unmounted. Returns the unsubscribe.
 */
export function followLifecycle(source: LifecycleSource, set: (state: UpdateLifecycleState) => void): () => void {
  let live = true
  void source.getUpdateState().then((state) => {
    if (live) set(state)
  })
  const off = source.onUpdateState((state) => {
    live = false
    set(state)
  })
  return () => {
    live = false
    off()
  }
}
