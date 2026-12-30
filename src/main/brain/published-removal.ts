/**
 * Finishing what a removal started: the published copies after publishing was turned off, half-done retractions, and
 * meeting text left on the agenda. A marker on this device records an unfinished turn-off. It is used instead of
 * "publishing is off and pages exist", which would also delete the pages another device publishes into a synced folder.
 */
import { app } from 'electron'
import { access, mkdir, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Settings } from '@shared/ipc'
import { removeStrayGraphCache } from '../graph-scope'
import { purgeGraphArtifacts } from '../graphify'
import { forgetHeldWrite, saveNewestLater } from '../infra/storage/held-writes'
import { auditLog, mainLog } from '../logger'
import { brainDir } from './brain-root'
import { followOnce, followRecords, removeTitlePages } from './foundation/follow'
import { cloudSyncActive } from './foundation/io'
import { purgeOkfMirror } from './okf-mirror'
import { scrubAgenda } from './retract-copies'
import { resumePendingRetractions, type UpdateIndex } from './retract-meeting'
import { readIndexAsync } from './store'
import { publishingConfirmed, publishingRevoked, removeWiki } from './wiki-files'

const marker = (): string => join(app.getPath('userData'), 'publish-removal-pending')

/** Called as soon as publishing counts as off: a quit writes the marker, so the next start removes the pages. */
export const noteRemovalPending = (): Promise<void> =>
  saveNewestLater(marker(), Buffer.alloc(0), 0o600, () => undefined).catch((error) =>
    mainLog.warn(`[publish] removal could not be recorded for a retry: ${String(error)}`)
  )

async function removalDone(): Promise<void> {
  forgetHeldWrite(marker())
  await rm(marker(), { force: true })
}

/** Removes what publishing wrote: both page copies and the graph built from them. `ok` when nothing of ours is left. */
export async function removePublishedFiles(s: Settings): Promise<{ ok: boolean }> {
  await mkdir(dirname(marker()), { recursive: true }).catch(() => undefined)
  await noteRemovalPending()
  if (purgeGraphArtifacts()) auditLog('graph.purged', { reason: 'publishing-off' })
  // Turning publishing on again ends the removal: what is there then is being published.
  const wiki = await removeWiki(s, { stop: publishingConfirmed })
  let left = 1
  try {
    left = (await purgeOkfMirror(brainDir(s))).unverifiable
  } catch (error) {
    mainLog.warn(`[publish] second brain pages could not be removed: ${String(error)}`)
  }
  const records = await followRecords(brainDir(s), { write: false })
  const ok = wiki.ok && left === 0 && records === 0
  if (ok) await removalDone()
  return { ok }
}

/** At start: finishes whatever a crash, a locked file or an earlier version left behind. */
export async function resumeRemovals(
  s: Settings,
  excise: (s: Settings, file: string) => Promise<unknown>,
  updateIndex: UpdateIndex
): Promise<void> {
  const retried = await resumePendingRetractions(s, excise, updateIndex).catch(() => 0)
  try {
    const unfinished = await access(marker()).then(
      () => true,
      () => false
    )
    if (unfinished) {
      if (!s.publishBrainPages) await removePublishedFiles(s)
      // `s` can be older than the person's change. The marker is then that of a removal that has just begun.
      else if (!publishingRevoked()) await removalDone()
    }
    // What an earlier version left. Not while a rebuild still has to store the meetings and records again.
    if ((await readIndexAsync(s)).replayPending) return
    await scrubAgenda(s, '')
    await removeStrayGraphCache(s)
    const root = brainDir(s)
    if (await cloudSyncActive(root)) return
    await removeTitlePages(root)
    await followOnce(root, { write: !!s.publishBrainPages, again: retried > 0 })
  } catch (error) {
    mainLog.warn(`[brain] an earlier removal could not be finished: ${String(error)}`)
  }
}
