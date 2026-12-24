/**
 * history-ipc.ts — the History list, search and open-in-editor handlers.
 *
 * Moved verbatim from the main entry point. Each handler keeps its main-window sender gate and sign-in
 * gate; the list request is traced through the History tracer the caller owns (see history-trace-ipc.ts).
 */
import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { withheldRecallSearch } from '@shared/coach-recall'
import { IPC } from '@shared/ipc'
import { withoutVerbatimPrefix } from '../lifecycle/profile-path'
import { auditLog } from '../logger'
import { safeMeetingBasename } from '../meeting-path'
import { getSettings } from '../store'
import { resolveMeetingsFolder } from '../transcripts'
import { meetingOpenTarget } from '../history-actions'
import { listMeetings, listNewestMeetings, searchMeetingsLatest } from '../history-read'
import { installedCompanyBrainLink } from '../brain/foundation/company-link'
import { openExplicitly } from '../recall'
import type { HistoryTracer } from '../infra/observability/history-trace'

export interface HistoryIpcDependencies {
  ipcMain: Pick<IpcMain, 'handle'>
  /** Main-window top frame only. */
  assertMainWindow: (event: IpcMainInvokeEvent) => void
  requireAuth: () => boolean
  history: Pick<HistoryTracer, 'traceList'>
  /** OS open of a file; resolves to an error string, or '' on success. */
  openPath: (path: string) => Promise<string>
}

/** A failed list or search crosses to the renderer as this sentence only: an fs or keychain error can name a
 *  path or a meeting file. */
function unread(): never {
  throw new Error('History could not be read.')
}

export function registerHistoryIpc(deps: HistoryIpcDependencies): void {
  const { ipcMain, assertMainWindow, requireAuth, history, openPath } = deps
  // `newest`: History's first page. Everyone else asks for the full list.
  ipcMain.handle(IPC.recallList, (e, trace: unknown, newest?: unknown) => {
    assertMainWindow(e)
    return history.traceList(trace, () => {
      if (!requireAuth()) return Promise.resolve([])
      return (typeof newest === 'number' ? listNewestMeetings(newest) : listMeetings()).catch(unread)
    })
  })
  ipcMain.handle(IPC.recallSearch, (e, q: string) => {
    assertMainWindow(e)
    if (!requireAuth()) return withheldRecallSearch()
    const query = String(q ?? '')
    const company = installedCompanyBrainLink()
    if (!company) return searchMeetingsLatest(query).catch(unread)
    return Promise.all([searchMeetingsLatest(query).catch(unread), company.recallLine(query).catch(() => null)]).then(
      ([result, companyLine]) => (companyLine ? { ...result, companyLine } : result)
    )
  })
  ipcMain.handle(IPC.recallOpen, async (e, file: string) => {
    assertMainWindow(e)
    if (!requireAuth()) return ''
    const folder = resolveMeetingsFolder(getSettings())
    const safeName = safeMeetingBasename(file)
    // Only ever open Métis's own .md meeting transcripts. The meetings folder is user-chosen
    // (could be Desktop/Downloads), and shell.openPath launches the OS handler for whatever it finds,
    // which would execute a .command/.app/.exe. Mirror deleteMeeting()/debriefSave()'s .md guard.
    if (!safeName) return ''
    // Encrypted transcripts are unreadable in an editor — the target is a decrypted temp copy instead.
    const target = await openExplicitly(
      safeName,
      (event) => e.sender.send(IPC.recallHydration, event),
      (options) => meetingOpenTarget(folder, safeName, options)
    )
    if (!target.ok) return target.error
    auditLog('recall.open', { encrypted: target.encrypted })
    return openPath(withoutVerbatimPrefix(target.path))
  })
}
